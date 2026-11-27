"""Studio 的资产 → Neo4j 图谱。

图上的形状必须是「中心节点 + 子节点」，不能是一堆平铺的图：

              (底图) (前视) (后视) (左视) (右视) (顶视) (底视)
                  \\    |     |     |     |     |    /
                   (Entity: 六轴机械臂)  ← 中心节点
                        |
                   (Entity: 机身)      ← 零件
                        |
                   (Entity: 外壳)      ← 子零件

平铺的坏处很实在：七张图在图上互相没关系，既看不出它们属于同一个资产，
也回答不了「这个装配体拆出了哪些零件、零件又拆出了什么」——而这正是实物资产最需要的。

连接参数从环境变量读，默认指向本机 7690（不是 Neo4j 默认的 7687，这套装的是 7690）。
neo4j 驱动是可选依赖：不在就整体降级，入库照走本地文件，不影响别的功能。
"""

from __future__ import annotations

import os
import socket
import time
from pathlib import Path
from urllib.parse import urlparse


# Neo4j 没起时，驱动会在每个候选地址上重试几秒；四个候选叠起来十几秒，
# 而这只是「能不能用图谱」的一次探测。失败后二十秒内不再重试。
GRAPH_RETRY_SECONDS = 20.0


class Neo4jAssetGraph:
    def __init__(self, uri: str = "", user: str = "", password: str = "", timeout: int = 5):
        self.uri = uri or os.environ.get("NEO4J_URI", "bolt://localhost:7690")
        self.user = user or os.environ.get("NEO4J_USER", "neo4j")
        self.password = password or os.environ.get("NEO4J_PASSWORD", "comfyui123")
        self.timeout = timeout
        self._driver = None
        self._failed_until = 0.0

    # ---- 连接 ----

    def _connection(self):
        if self._driver is not None:
            return self._driver
        if time.monotonic() < self._failed_until:
            return None
        try:
            from neo4j import GraphDatabase
        except Exception:
            return None
        # 逐个试候选地址：这套 Neo4j 装在 7690，但环境里可能还留着旧默认值 7688。
        # 只认第一个地址的话，配错一次就永久静默失效 —— 之前素材一直没入图就是这么来的。
        for uri in self._candidates():
            if not self._port_open(uri):
                continue
            try:
                driver = GraphDatabase.driver(
                    uri, auth=(self.user, self.password), connection_timeout=self.timeout,
                )
                driver.verify_connectivity()
            except Exception:
                continue
            self.uri = uri
            self._driver = driver
            self._failed_until = 0.0
            return driver
        self._failed_until = time.monotonic() + GRAPH_RETRY_SECONDS
        return None

    @staticmethod
    def _port_open(uri: str) -> bool:
        """先探端口再交给驱动。

        端口没监听时 TCP 连接被拒是毫秒级，而驱动会带退避重试几秒。四个候选地址
        全试一遍，就是「打开资产库转十秒」的来源。
        """
        parsed = urlparse(uri)
        host = parsed.hostname or "localhost"
        port = parsed.port or 7687
        # 本机端口没监听时不是立刻 RST，而是把 SYN 丢掉：0.1 秒就能判掉；
        # 远程地址留 1 秒，免得把慢一点但活着的库误判成不在。
        wait = 0.1 if host in ("localhost", "127.0.0.1", "::1") else 1.0
        try:
            with socket.create_connection((host, port), timeout=wait):
                return True
        except OSError:
            return False

    def _candidates(self) -> list[str]:
        out: list[str] = []
        for uri in (self.uri, "bolt://localhost:7690", "bolt://localhost:7687", "bolt://localhost:7688"):
            if uri and uri not in out:
                out.append(uri)
        return out

    def available(self) -> tuple[bool, str]:
        driver = self._connection()
        if driver is None:
            return False, "Neo4j 未连接（%s）；资产仍会入本地素材库，只是图上暂时看不到" % self.uri
        return True, "Neo4j 已连接：%s" % self.uri

    def capability(self) -> dict:
        ok, detail = self.available()
        return {"available": ok, "detail": detail, "uri": self.uri}

    def close(self) -> None:
        if self._driver is not None:
            try:
                self._driver.close()
            except Exception:
                pass
            self._driver = None
        self._failed_until = 0.0

    # ---- 写 ----

    def index_entity(
        self,
        entity_id: str,
        name: str,
        kind: str,
        description: str = "",
        images: list[tuple[str, str, Path]] | None = None,
        tags: list[str] | None = None,
        parent_id: str = "",
        metadata: dict | None = None,
    ) -> bool:
        """一个资产一次写完：中心节点 + 七个子节点 + 标签 + 与父件的零件关系。

        images 是 [(role, label, path)]，role 用 base/front/back/left/right/top/bottom。
        """
        driver = self._connection()
        if driver is None:
            return False
        rows = [
            {"path": str(Path(path)), "role": str(role), "label": str(label), "order": index}
            for index, (role, label, path) in enumerate(images or [])
            if Path(path).is_file()
        ]
        clean_tags = [str(t).strip() for t in (tags or []) if str(t).strip()]
        try:
            with driver.session() as session:
                session.run(
                    """
                    MERGE (e:Entity {id:$id})
                    SET e.name=$name, e.kind=$kind, e.description=$description,
                        e.source='studio', e.updated=$updated, e.extra=$extra
                    """,
                    id=entity_id, name=name, kind=kind, description=description,
                    updated=time.strftime("%Y-%m-%d %H:%M:%S"),
                    extra=_json(metadata or {}),
                )
                # 先清掉这个中心节点原有的图子节点关系，再按当前的图重建：
                # 重出一张效果图就换一张，不能让旧图一直挂在图上
                session.run(
                    "MATCH (e:Entity {id:$id})-[r:HAS_IMAGE]->(i:Image) DETACH DELETE i",
                    id=entity_id,
                )
                if rows:
                    session.run(
                        """
                        MATCH (e:Entity {id:$id})
                        UNWIND $rows AS row
                        MERGE (i:Image {path:row.path})
                        SET i.role=row.role, i.label=row.label, i.owner=$id
                        MERGE (e)-[rel:HAS_IMAGE]->(i)
                        SET rel.role=row.role, rel.order=row.order
                        """,
                        id=entity_id, rows=rows,
                    )
                session.run(
                    "MATCH (e:Entity {id:$id})-[r:HAS_TAG]->(t:Tag) DELETE r",
                    id=entity_id,
                )
                for tag in clean_tags:
                    session.run(
                        """
                        MATCH (e:Entity {id:$id})
                        MERGE (t:Tag {name:$tag})
                        MERGE (e)-[:HAS_TAG]->(t)
                        """,
                        id=entity_id, tag=tag,
                    )
                if parent_id:
                    # MERGE 和 MATCH 之间必须有 WITH，不然 Neo4j 5 直接报语法错误
                    session.run(
                        """
                        MERGE (p:Entity {id:$pid})
                        WITH p
                        MATCH (c:Entity {id:$cid})
                        MERGE (p)-[:HAS_PART]->(c)
                        """,
                        pid=parent_id, cid=entity_id,
                    )
            return True
        except Exception as exc:
            # 静默失败查起来太痛苦了（MERGE/MATCH 缺 WITH 这种就是这样被埋掉的），留一行痕迹
            print("[studio] 入图失败 %s：%s" % (name, exc), flush=True)
            return False

    def delete_entity(self, entity_id: str) -> bool:
        driver = self._connection()
        if driver is None:
            return False
        try:
            with driver.session() as session:
                session.run("MATCH (e:Entity {id:$id}) DETACH DELETE e", id=entity_id)
            return True
        except Exception:
            return False

    def link_part(self, parent_id: str, child_id: str) -> bool:
        """补一条零件关系：拆件作业建出的子资产要挂到父件下。"""
        driver = self._connection()
        if driver is None or not parent_id or not child_id:
            return False
        try:
            with driver.session() as session:
                session.run(
                    """
                    MERGE (p:Entity {id:$pid})
                    MERGE (c:Entity {id:$cid})
                    MERGE (p)-[:HAS_PART]->(c)
                    """,
                    pid=parent_id, cid=child_id,
                )
            return True
        except Exception:
            return False

    # ---- 读 ----

    def read(self) -> dict:
        """整张资产图：中心节点、图子节点、零件层级、标签，前端直接画。"""
        driver = self._connection()
        if driver is None:
            return {"nodes": [], "edges": [], "available": False}
        try:
            with driver.session() as session:
                entities = session.run(
                    "MATCH (e:Entity) RETURN e.id AS id, e.name AS name, e.kind AS kind, e.description AS description"
                ).data()
                images = session.run(
                    "MATCH (e:Entity)-[r:HAS_IMAGE]->(i:Image) "
                    "RETURN e.id AS owner, i.path AS path, i.role AS role, i.label AS label, r.order AS ord"
                ).data()
                parts = session.run(
                    "MATCH (p:Entity)-[:HAS_PART]->(c:Entity) RETURN p.id AS parent, c.id AS child"
                ).data()
                tags = session.run(
                    "MATCH (e:Entity)-[:HAS_TAG]->(t:Tag) RETURN e.id AS owner, t.name AS name"
                ).data()
        except Exception:
            return {"nodes": [], "edges": [], "available": True}

        nodes = [{
            "id": e["id"], "type": "entity", "label": e.get("name") or e["id"],
            "kind": e.get("kind") or "", "description": e.get("description") or "",
        } for e in entities]
        for item in images:
            node_id = "img:" + str(item["path"])
            nodes.append({
                "id": node_id, "type": "image", "label": item.get("label") or item.get("role") or "图",
                "role": item.get("role") or "", "path": item.get("path") or "",
                "owner": item.get("owner") or "",
            })
        seen_tags = set()
        for item in tags:
            name = str(item.get("name") or "")
            if not name:
                continue
            node_id = "tag:" + name
            if node_id not in seen_tags:
                seen_tags.add(node_id)
                nodes.append({"id": node_id, "type": "tag", "label": name})
        edges = [
            {"from": item["owner"], "to": "img:" + str(item["path"]), "relation": "HAS_IMAGE"}
            for item in images
        ]
        edges += [{"from": item["parent"], "to": item["child"], "relation": "HAS_PART"} for item in parts]
        edges += [
            {"from": item["owner"], "to": "tag:" + str(item["name"]), "relation": "HAS_TAG"}
            for item in tags if item.get("name")
        ]
        return {"nodes": nodes, "edges": edges, "available": True}


def _json(data: dict) -> str:
    import json
    try:
        return json.dumps(data, ensure_ascii=False)
    except Exception:
        return "{}"
