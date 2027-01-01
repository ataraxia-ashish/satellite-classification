import joblib, json
import pandas as pd

def load(root="/content/drive/MyDrive/space_debris_project"):
    return joblib.load(f"{root}/models/debris_classifier_bundle.joblib")

def predict(df_raw, bundle, model="HistGB(balanced)"):
    X = df_raw[bundle["features"]].astype(float)
    if model.startswith("LogReg"):
        X = X.fillna(pd.Series(bundle["impute_medians"]))
    return pd.DataFrame({"p_debris": bundle["models"][model].predict_proba(X)[:, 1],
                         "pred": bundle["models"][model].predict(X)}, index=df_raw.index)
