from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from ..domain import Artifact, Asset, IntentResolution, Job, NotFoundError, Project, ReferenceImage, Shot, utc_now


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _dict(value: str | None) -> dict:
    if not value:
        return {}
    data = json.loads(value)
    return data if isinstance(data, dict) else {}


class SQLiteProjectRepository:
    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._migrate()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _migrate(self) -> None:
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS studio_schema (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS studio_projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    idea TEXT NOT NULL,
                    script TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    planner_mode TEXT NOT NULL DEFAULT '',
                    revision INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS studio_assets (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
                    parent_asset_id TEXT,
                    kind TEXT NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL,
                    build_brief TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    source_kind TEXT NOT NULL,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS studio_assets_project ON studio_assets(project_id);
                CREATE TABLE IF NOT EXISTS studio_shots (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    duration_seconds REAL NOT NULL,
                    action TEXT NOT NULL,
                    scene TEXT NOT NULL DEFAULT '',
                    composition TEXT NOT NULL DEFAULT '',
                    sound TEXT NOT NULL DEFAULT '',
                    dialogue TEXT NOT NULL DEFAULT '',
                    shot_size TEXT NOT NULL,
                    camera TEXT NOT NULL,
                    visual_prompt TEXT NOT NULL,
                    asset_ids_json TEXT NOT NULL DEFAULT '[]',
                    resolutions_json TEXT NOT NULL DEFAULT '[]'
                );
                CREATE INDEX IF NOT EXISTS studio_shots_project ON studio_shots(project_id, position);
                CREATE TABLE IF NOT EXISTS studio_asset_references (
                    id TEXT PRIMARY KEY,
                    asset_id TEXT NOT NULL REFERENCES studio_assets(id) ON DELETE CASCADE,
                    role TEXT NOT NULL,
                    original_name TEXT NOT NULL,
                    stored_path TEXT NOT NULL UNIQUE,
                    mime_type TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS studio_references_asset ON studio_asset_references(asset_id);
                CREATE TABLE IF NOT EXISTS studio_artifacts (
                    id TEXT PRIMARY KEY,
                    asset_id TEXT NOT NULL REFERENCES studio_assets(id) ON DELETE CASCADE,
                    job_id TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL,
                    stored_path TEXT NOT NULL,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS studio_artifacts_asset ON studio_artifacts(asset_id);
                CREATE TABLE IF NOT EXISTS studio_jobs (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
                    asset_id TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL,
                    status TEXT NOT NULL,
                    stage TEXT NOT NULL,
                    progress INTEGER NOT NULL,
                    input_json TEXT NOT NULL DEFAULT '{}',
                    output_json TEXT NOT NULL DEFAULT '{}',
                    error TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS studio_jobs_project ON studio_jobs(project_id, created_at DESC);
                """
            )
            conn.execute("INSERT OR IGNORE INTO studio_schema(version, applied_at) VALUES(1, ?)", (utc_now(),))
            shot_columns = {row[1] for row in conn.execute("PRAGMA table_info(studio_shots)")}
            for column in ("scene", "composition", "sound"):
                if column not in shot_columns:
                    conn.execute("ALTER TABLE studio_shots ADD COLUMN %s TEXT NOT NULL DEFAULT ''" % column)
            conn.execute("INSERT OR IGNORE INTO studio_schema(version, applied_at) VALUES(2, ?)", (utc_now(),))

    def create_project(self, project: Project) -> Project:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO studio_projects(id,name,idea,script,status,planner_mode,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (project.id, project.name, project.idea, project.script, project.status, project.planner_mode,
                 project.revision, project.created_at, project.updated_at),
            )
        return self.get_project(project.id)

    def list_projects(self) -> list[Project]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM studio_projects ORDER BY updated_at DESC").fetchall()
            counts = {
                row["project_id"]: (row["shots"], row["assets"])
                for row in conn.execute(
                    "SELECT p.id project_id, (SELECT count(*) FROM studio_shots s WHERE s.project_id=p.id) shots, "
                    "(SELECT count(*) FROM studio_assets a WHERE a.project_id=p.id) assets FROM studio_projects p"
                )
            }
        projects = [self._project_row(row) for row in rows]
        for project in projects:
            shot_count, asset_count = counts.get(project.id, (0, 0))
            project.shots = [None] * shot_count
            project.assets = [None] * asset_count
        return projects

    def get_project(self, project_id: str) -> Project:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM studio_projects WHERE id=?", (project_id,)).fetchone()
            if not row:
                raise NotFoundError("项目不存在：" + project_id)
            project = self._project_row(row)
            project.shots = [self._shot_row(item) for item in conn.execute(
                "SELECT * FROM studio_shots WHERE project_id=? ORDER BY position", (project_id,)
            )]
            project.assets = [self._asset_row(conn, item) for item in conn.execute(
                "SELECT * FROM studio_assets WHERE project_id=? ORDER BY created_at, name", (project_id,)
            )]
            return project

    def update_project_brief(self, project_id: str, idea: str, name: str = "") -> Project:
        now = utc_now()
        with self._connect() as conn:
            if name:
                cur = conn.execute(
                    "UPDATE studio_projects SET name=?,idea=?,revision=revision+1,updated_at=? WHERE id=?",
                    (name, idea, now, project_id),
                )
            else:
                cur = conn.execute(
                    "UPDATE studio_projects SET idea=?,revision=revision+1,updated_at=? WHERE id=?",
                    (idea, now, project_id),
                )
            if not cur.rowcount:
                raise NotFoundError("项目不存在：" + project_id)
        return self.get_project(project_id)

    def update_project_script(self, project_id: str, script: str, planner_mode: str) -> Project:
        now = utc_now()
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE studio_projects SET script=?,status='scripted',planner_mode=?,revision=revision+1,updated_at=? WHERE id=?",
                (script, planner_mode, now, project_id),
            )
            if not cur.rowcount:
                raise NotFoundError("项目不存在：" + project_id)
        return self.get_project(project_id)

    def replace_breakdown(self, project_id: str, shots: list[Shot], assets: list[Asset], planner_mode: str) -> Project:
        now = utc_now()
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM studio_projects WHERE id=?", (project_id,)).fetchone():
                raise NotFoundError("项目不存在：" + project_id)
            conn.execute("DELETE FROM studio_shots WHERE project_id=?", (project_id,))
            for asset in assets:
                conn.execute(
                    "INSERT INTO studio_assets(id,project_id,parent_asset_id,kind,name,description,build_brief,status,source_kind,metadata_json,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,name=excluded.name,"
                    "description=excluded.description,build_brief=excluded.build_brief,metadata_json=excluded.metadata_json,updated_at=excluded.updated_at",
                    (asset.id, project_id, asset.parent_asset_id or None, asset.kind, asset.name, asset.description,
                     asset.build_brief, asset.status, asset.source_kind, _json(asset.metadata), asset.created_at, now),
                )
            for shot in shots:
                conn.execute(
                    "INSERT INTO studio_shots(id,project_id,position,title,duration_seconds,action,scene,composition,sound,dialogue,shot_size,camera,visual_prompt,asset_ids_json,resolutions_json) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (shot.id, project_id, shot.number, shot.title, shot.duration_seconds, shot.action,
                     shot.scene, shot.composition, shot.sound, shot.dialogue, shot.shot_size, shot.camera,
                     shot.visual_prompt, _json(shot.asset_ids),
                     _json([item.to_dict() for item in shot.abstract_resolutions])),
                )
            conn.execute(
                "UPDATE studio_projects SET status='planned',planner_mode=?,revision=revision+1,updated_at=? WHERE id=?",
                (planner_mode, now, project_id),
            )
        return self.get_project(project_id)

    def get_asset(self, asset_id: str) -> Asset:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM studio_assets WHERE id=?", (asset_id,)).fetchone()
            if not row:
                raise NotFoundError("资产不存在：" + asset_id)
            return self._asset_row(conn, row)

    def update_asset(self, asset: Asset) -> Asset:
        asset.updated_at = utc_now()
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE studio_assets SET parent_asset_id=?,kind=?,name=?,description=?,build_brief=?,status=?,source_kind=?,metadata_json=?,updated_at=? WHERE id=?",
                (asset.parent_asset_id or None, asset.kind, asset.name, asset.description, asset.build_brief,
                 asset.status, asset.source_kind, _json(asset.metadata), asset.updated_at, asset.id),
            )
            if not cur.rowcount:
                raise NotFoundError("资产不存在：" + asset.id)
            conn.execute("UPDATE studio_projects SET revision=revision+1,updated_at=? WHERE id=?", (asset.updated_at, asset.project_id))
        return self.get_asset(asset.id)

    def add_reference(self, asset_id: str, reference: ReferenceImage) -> Asset:
        now = utc_now()
        with self._connect() as conn:
            row = conn.execute("SELECT project_id,status FROM studio_assets WHERE id=?", (asset_id,)).fetchone()
            if not row:
                raise NotFoundError("资产不存在：" + asset_id)
            conn.execute(
                "INSERT INTO studio_asset_references(id,asset_id,role,original_name,stored_path,mime_type,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)",
                (reference.id, asset_id, reference.role, reference.original_name, reference.stored_path,
                 reference.mime_type, reference.sha256, reference.created_at),
            )
            status = "referenced" if row["status"] == "brief" else row["status"]
            conn.execute("UPDATE studio_assets SET status=?,updated_at=? WHERE id=?", (status, now, asset_id))
            conn.execute("UPDATE studio_projects SET revision=revision+1,updated_at=? WHERE id=?", (now, row["project_id"]))
        return self.get_asset(asset_id)

    def add_artifact(self, asset_id: str, artifact: Artifact) -> Asset:
        now = utc_now()
        with self._connect() as conn:
            row = conn.execute("SELECT project_id FROM studio_assets WHERE id=?", (asset_id,)).fetchone()
            if not row:
                raise NotFoundError("资产不存在：" + asset_id)
            conn.execute(
                "INSERT INTO studio_artifacts(id,asset_id,job_id,kind,stored_path,metadata_json,created_at) VALUES(?,?,?,?,?,?,?)",
                (artifact.id, asset_id, artifact.job_id, artifact.kind, artifact.stored_path,
                 _json(artifact.metadata), artifact.created_at),
            )
            conn.execute("UPDATE studio_assets SET updated_at=? WHERE id=?", (now, asset_id))
            conn.execute("UPDATE studio_projects SET revision=revision+1,updated_at=? WHERE id=?", (now, row["project_id"]))
        return self.get_asset(asset_id)

    def add_derived_assets(self, project_id: str, assets: list[Asset]) -> Project:
        now = utc_now()
        with self._connect() as conn:
            if not conn.execute("SELECT 1 FROM studio_projects WHERE id=?", (project_id,)).fetchone():
                raise NotFoundError("项目不存在：" + project_id)
            for asset in assets:
                conn.execute(
                    "INSERT INTO studio_assets(id,project_id,parent_asset_id,kind,name,description,build_brief,status,source_kind,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (asset.id, project_id, asset.parent_asset_id or None, asset.kind, asset.name, asset.description,
                     asset.build_brief, asset.status, asset.source_kind, _json(asset.metadata), asset.created_at, asset.updated_at),
                )
            conn.execute("UPDATE studio_projects SET revision=revision+1,updated_at=? WHERE id=?", (now, project_id))
        return self.get_project(project_id)

    def create_job(self, job: Job) -> Job:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO studio_jobs(id,project_id,asset_id,kind,status,stage,progress,input_json,output_json,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (job.id, job.project_id, job.asset_id, job.kind, job.status, job.stage, job.progress,
                 _json(job.input), _json(job.output), job.error, job.created_at, job.updated_at),
            )
        return self.get_job(job.id)

    def get_job(self, job_id: str) -> Job:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM studio_jobs WHERE id=?", (job_id,)).fetchone()
            if not row:
                raise NotFoundError("作业不存在：" + job_id)
            return self._job_row(row)

    def list_jobs(self, project_id: str = "", limit: int = 50) -> list[Job]:
        limit = max(1, min(int(limit), 200))
        with self._connect() as conn:
            if project_id:
                rows = conn.execute(
                    "SELECT * FROM studio_jobs WHERE project_id=? ORDER BY created_at DESC LIMIT ?", (project_id, limit)
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM studio_jobs ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [self._job_row(row) for row in rows]

    def update_job(self, job: Job) -> Job:
        job.updated_at = utc_now()
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE studio_jobs SET status=?,stage=?,progress=?,input_json=?,output_json=?,error=?,updated_at=? WHERE id=?",
                (job.status, job.stage, job.progress, _json(job.input), _json(job.output), job.error, job.updated_at, job.id),
            )
            if not cur.rowcount:
                raise NotFoundError("作业不存在：" + job.id)
        return self.get_job(job.id)

    def fail_interrupted_jobs(self) -> None:
        now = utc_now()
        with self._connect() as conn:
            conn.execute(
                "UPDATE studio_jobs SET status='failed',stage='服务重启',error='服务重启中断了本地桌面作业，请重新提交',updated_at=? WHERE status IN ('queued','running')",
                (now,),
            )

    @staticmethod
    def _project_row(row: sqlite3.Row) -> Project:
        return Project(
            id=row["id"], name=row["name"], idea=row["idea"], script=row["script"], status=row["status"],
            planner_mode=row["planner_mode"], revision=row["revision"], created_at=row["created_at"], updated_at=row["updated_at"],
        )

    @staticmethod
    def _shot_row(row: sqlite3.Row) -> Shot:
        resolutions = []
        for item in json.loads(row["resolutions_json"] or "[]"):
            resolutions.append(IntentResolution(
                source_text=str(item.get("source_text") or ""), meaning=str(item.get("meaning") or ""),
                visible_evidence=[str(value) for value in item.get("visible_evidence") or []],
                shot_treatment=str(item.get("shot_treatment") or ""), confidence=float(item.get("confidence") or 0),
                needs_confirmation=bool(item.get("needs_confirmation")),
            ))
        return Shot(
            id=row["id"], number=row["position"], title=row["title"], duration_seconds=row["duration_seconds"],
            action=row["action"], scene=row["scene"], composition=row["composition"], sound=row["sound"],
            dialogue=row["dialogue"], shot_size=row["shot_size"], camera=row["camera"],
            visual_prompt=row["visual_prompt"], asset_ids=json.loads(row["asset_ids_json"] or "[]"),
            abstract_resolutions=resolutions,
        )

    def _asset_row(self, conn: sqlite3.Connection, row: sqlite3.Row) -> Asset:
        refs = [ReferenceImage(
            id=item["id"], role=item["role"], original_name=item["original_name"], stored_path=item["stored_path"],
            mime_type=item["mime_type"], sha256=item["sha256"], created_at=item["created_at"],
        ) for item in conn.execute(
            "SELECT * FROM studio_asset_references WHERE asset_id=? ORDER BY created_at", (row["id"],)
        )]
        artifacts = [Artifact(
            id=item["id"], kind=item["kind"], stored_path=item["stored_path"], job_id=item["job_id"],
            metadata=_dict(item["metadata_json"]), created_at=item["created_at"],
        ) for item in conn.execute(
            "SELECT * FROM studio_artifacts WHERE asset_id=? ORDER BY created_at", (row["id"],)
        )]
        return Asset(
            id=row["id"], project_id=row["project_id"], parent_asset_id=row["parent_asset_id"] or "",
            kind=row["kind"], name=row["name"], description=row["description"], build_brief=row["build_brief"],
            status=row["status"], source_kind=row["source_kind"], metadata=_dict(row["metadata_json"]),
            references=refs, artifacts=artifacts, created_at=row["created_at"], updated_at=row["updated_at"],
        )

    @staticmethod
    def _job_row(row: sqlite3.Row) -> Job:
        return Job(
            id=row["id"], project_id=row["project_id"], asset_id=row["asset_id"], kind=row["kind"],
            status=row["status"], stage=row["stage"], progress=row["progress"], input=_dict(row["input_json"]),
            output=_dict(row["output_json"]), error=row["error"], created_at=row["created_at"], updated_at=row["updated_at"],
        )
