# Satellite Tracker + Space Debris Classifier

A 3D Earth in the browser showing low Earth orbit (LEO) objects, with a machine learning model that labels each one **debris-like** or **active-like** from its orbit data.

Final internship project at **Prelytix Pvt Ltd**.

**Live demo:** https://satellite-classification-gpss.onrender.com
(Hosted on Render's free tier. The service sleeps when idle, so the first load is slow.)

## Features

- 3D Earth with real day/night and orbit zone layers
- CSV upload and manual satellite entry
- Debris, Active and Unclassified counts and filters
- Search and data table
- Simulation speed from 1x to 1000x
- Loading screen, classification progress card and backend-offline error

## Tech stack

| Part | Tools |
|---|---|
| Frontend | Vite, React |
| Backend | FastAPI, uvicorn |
| Model | scikit-learn `HistGradientBoostingClassifier` |
| Hosting | Render |

## Run locally

Requires **Python 3.13** and **Node.js 20.19+ or 22.12+**.

```bash
git clone https://github.com/ataraxia-ashish/satellite-classification.git
cd satellite-classification
pip install -r requirements.txt
npm install
npm run build
python server.py
```

Open http://localhost:8000

## CSV format

| Purpose | Columns |
|---|---|
| Classification (required) | `NORAD_CAT_ID`, `MEAN_MOTION`, `ECCENTRICITY`, `BSTAR`, `MEAN_MOTION_DOT` |
| Orbit drawing | `INCLINATION`, `RA_OF_ASC_NODE`, `ARG_OF_PERICENTER`, `MEAN_ANOMALY`, `EPOCH` |
| Optional | `OBJECT_NAME` |

## API

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Model name, threshold and feature list |
| POST | `/api/predict` | Classify a batch of objects |

Example request body:

```json
{
  "sats": [
    {
      "NORAD_CAT_ID": 25544,
      "MEAN_MOTION": 15.5,
      "ECCENTRICITY": 0.0005,
      "BSTAR": 0.0002,
      "MEAN_MOTION_DOT": 0.0001
    }
  ]
}
```

Each result has `p` (debris-like probability), `pred` (`1` debris-like, `0` active-like, `-1` refused), `status` (`OK`, `WARN` or `REFUSED`) and `note`. Only the first 50,000 objects of a batch are processed.

## Model

**Data:** CelesTrak GP and SATCAT, snapshot of 7 December 2026. 19,610 objects: 16,929 active and 2,681 debris. Debris comes from the Fengyun-1C, Cosmos-2251 and Iridium-33 breakups, plus 2 Cosmos-1408 objects.

**Features (9):** perigee, apogee, eccentricity, mean motion, BSTAR, mean motion dot, mean altitude, altitude spread, log of absolute BSTAR.

**Inclination is excluded.** Each breakup sits in a narrow inclination band, so the model memorised the event. With inclination, leave-one-breakup-out F1 fell to 0.27.

### Evaluation

The honest score is **leave-one-breakup-out**: train without one breakup, then test on it.

| Model | Precision | Recall | Debris F1 |
|---|---|---|---|
| **HistGB** | 0.915 | 0.757 | **0.816** |
| Random Forest | 0.933 | 0.740 | 0.815 |
| Logistic Regression | 0.576 | 0.729 | 0.630 |

HistGB by held-out breakup:

| Held out | Precision | Recall | F1 |
|---|---|---|---|
| Fengyun-1C | 0.987 | 0.568 | 0.721 |
| Cosmos-2251 | 0.972 | 0.881 | 0.924 |
| Iridium-33 | 0.786 | 0.822 | 0.804 |

Random 5-fold cross-validation gives F1 0.97, but this is inflated because fragments of the same breakup appear in both training and test folds.

![Random split vs leave-one-breakup-out F1](ml/figures/05_random_vs_lobo_f1.png)

![Out-of-fold confusion matrix (random folds), HistGB](ml/figures/06_oof_confusion_matrix_histgb.png)

![False positives and false negatives by altitude band](ml/figures/07_fp_fn_by_altitude_band.png)

## Orbit analysis

- Debris density peaks at high latitudes: 33.2% of debris samples are above 60°, against 11.8% for active satellites.
- 66.8% of debris has perigee at 600–800 km, while 71.4% of active satellites are at 400–600 km.

![Latitude density ratio](ml/figures/01_latitude_density_ratio.png)

![Perigee altitude share](ml/figures/02_perigee_altitude_share.png)

![Apogee altitude share](ml/figures/03_apogee_altitude_share.png)

![Perigee vs apogee](ml/figures/04_perigee_vs_apogee_scatter.png)

## Limitations

- LEO only (apogee up to 2,000 km).
- "Debris-like" means the orbit resembles the breakup fragments in the training data. It does not confirm that an object is debris.
- Other debris types, such as rocket bodies and mission debris, are not represented.
- New debris in active-like orbits can be missed.
- Not an operational tool. No reentry or collision risk prediction.

## Project structure

The app is at the repository root. Training work is in `ml/`:

| Folder | Contents |
|---|---|
| `ml/Notebook/` | `Satelite_Monitoring.ipynb` (analysis and training, written for Google Colab) |
| `ml/raw/` | Downloaded CelesTrak files |
| `ml/data/` | Cleaned, labelled dataset |
| `ml/config/` | Features, label rules and library versions |
| `ml/models/` | Saved model bundle |
| `ml/results/` | Metrics and predictions |
| `ml/figures/` | Charts |

One large intermediate file (`results/part_a/lat_df.csv`) is not included. To use `ml/guarded_predict.py` outside Colab, set the `DEBRIS_ROOT` environment variable to the `ml` folder.

## License

[MIT](LICENSE). Orbit data is from [CelesTrak](https://celestrak.org).
