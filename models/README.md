# Frozen models

`python -m src.models freeze VERSION --family linear --feature-set v0 --train-end 2026-11-04`
fits one model on every labelled event released and resolved by `--train-end` and writes
`VERSION.joblib` (the fitted scikit-learn Pipeline) and `VERSION.json` (feature list, spec,
training window, row count, library versions, sha256 of the training rows and of the joblib file).
Frozen means immutable: re-using a version name fails. `--models-dir DIR` writes somewhere else
(tests and dry runs); `--table PATH` reads another model table.

Load with `src.models.load(VERSION)`, which checks the joblib hash and warns if scikit-learn or
NumPy differ from the versions the model was fitted with. The pipeline pickles reference the classes
in `src.models` (`FeatureClipper`, `fill_history_fallback`, ...), so load it from the project root
(or with the project on `sys.path`) and always freeze through `python -m src.models`: the module
hands over to its importable copy so nothing is pickled as `__main__.X`, which no other process can
load (a regression test runs the CLI in a subprocess and loads the result).

The live model may use all events up to the freeze date, including the 2024-2026 test period; the
test-set evaluation (`python -m src.evaluate --final`) uses a model fit on train + validation only.
See the `src/models.py` docstring for the reasoning.
