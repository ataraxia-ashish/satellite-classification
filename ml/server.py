"""server.py - FastAPI wrapper around guarded_predict.py for the Satellite Tracker.

Put this file in the project root (next to guarded_predict.py) and run:
    pip install fastapi "uvicorn[standard]"
    python server.py
API:  http://127.0.0.1:8000   (docs: /docs)
"""
import os, math
from typing import List, Optional

import numpy as np
import pandas as pd
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# Project root = folder that holds this file (models/, config/, data/ live here).
os.environ.setdefault("DEBRIS_ROOT", os.path.dirname(os.path.abspath(__file__)))
import guarded_predict as G

MODEL_NAME = "HistGB(balanced)"
MAX_BATCH = 50000

app = FastAPI(title="Debris classifier API")
# The tracker is opened from file:// (origin "null"), so allow any origin. Local use only.
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class Sat(BaseModel):
    """One CelesTrak GP record. Field names match CelesTrak JSON."""
    NORAD_CAT_ID: int
    MEAN_MOTION: Optional[float] = None
    ECCENTRICITY: Optional[float] = None
    BSTAR: Optional[float] = None
    MEAN_MOTION_DOT: Optional[float] = None
    OBJECT_NAME: Optional[str] = ""


class Batch(BaseModel):
    sats: List[Sat]


@app.on_event("startup")
def _warm():
    G.load()          # load model once, fail early if files are missing


@app.get("/health")
def health():
    S = G.load()
    return {"ok": True, "model": MODEL_NAME, "threshold": S["thr"][MODEL_NAME], "features": S["feats"]}


@app.post("/predict")
def predict(batch: Batch):
    sats = batch.sats[:MAX_BATCH]
    if not sats:
        return {"results": {}}
    gp = pd.DataFrame([s.dict() for s in sats])
    # build_features needs these 4 numeric columns; missing values become NaN (REFUSED/WARN by guard)
    out = G.predict_raw(gp, MODEL_NAME)
    res = {}
    for nid, p, pred, st in zip(out["NORAD_CAT_ID"], out["p_debris"], out["pred"], out["status"]):
        ok = isinstance(p, (int, float, np.floating)) and not math.isnan(p)
        res[int(nid)] = {
            "p": round(float(p), 4) if ok else None,       # probability of "debris-like"
            "pred": int(pred),                              # 1 debris-like, 0 active-like, -1 refused
            "status": str(st).split(":")[0],                # OK | WARN | REFUSED
            "note": str(st)[:160] if str(st) != "OK" else ""
        }
    return {"model": MODEL_NAME, "count": len(res), "results": res}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)
