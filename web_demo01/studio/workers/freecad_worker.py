import json
import re
import sys
from pathlib import Path

import FreeCAD as App
import Import
import Mesh


def safe_name(value, fallback):
    value = re.sub(r"[^0-9A-Za-z_-]+", "_", str(value or "")).strip("_")
    return value[:80] or fallback


def main():
    source = Path(sys.argv[-3])
    output_dir = Path(sys.argv[-2])
    result_path = Path(sys.argv[-1])
    parts_dir = output_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)
    try:
        Import.open(str(source))
        document = App.ActiveDocument
        parts = []
        seen = set()
        index = 0
        for obj in document.Objects:
            shape = getattr(obj, "Shape", None)
            if shape is None or shape.isNull():
                continue
            solids = list(shape.Solids) or [shape]
            for solid_index, solid in enumerate(solids, 1):
                signature = (round(solid.Volume, 6), tuple(round(value, 6) for value in (
                    solid.BoundBox.XMin, solid.BoundBox.YMin, solid.BoundBox.ZMin,
                    solid.BoundBox.XMax, solid.BoundBox.YMax, solid.BoundBox.ZMax,
                )))
                if signature in seen:
                    continue
                seen.add(signature)
                index += 1
                label = str(getattr(obj, "Label", "") or getattr(obj, "Name", "") or "part_%03d" % index)
                name = safe_name(label, "part_%03d" % index)
                if len(solids) > 1:
                    name += "_%03d" % solid_index
                holder = document.addObject("Part::Feature", "StudioExport%03d" % index)
                holder.Shape = solid
                target = parts_dir / ("%03d_%s.stl" % (index, name))
                Mesh.export([holder], str(target))
                bb = solid.BoundBox
                parts.append({
                    "name": label,
                    "path": str(target),
                    "source_object": str(getattr(obj, "Name", "")),
                    "solid_index": solid_index,
                    "volume": float(solid.Volume),
                    "bounds": {"min": [bb.XMin, bb.YMin, bb.ZMin], "max": [bb.XMax, bb.YMax, bb.ZMax], "size": [bb.XLength, bb.YLength, bb.ZLength]},
                    "unit": "mm",
                })
                document.removeObject(holder.Name)
        result = {"ok": True, "parts": parts, "source_format": source.suffix.lower().lstrip("."), "unit": "mm"}
    except Exception as exc:
        result = {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
