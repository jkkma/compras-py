PYTHON ?= python
export PYTHONPATH := src
export OPENBLAS_NUM_THREADS := 2
export OMP_NUM_THREADS := 2

.PHONY: test reproduce dev-q2 browser-model verify-assets reproduce-items serve

test:
	$(PYTHON) -m unittest discover -s tests -p 'test_*.py' -v

verify-assets:
	$(PYTHON) -m compras_py.pack_browser_model --verify
	$(PYTHON) -m compras_py.item_model

dev-q2:
	@test -n "$(BUNDLE)" || { echo "Set BUNDLE to the pinned pre-July development bundle."; exit 2; }
	@temporary=$$(mktemp -d) && \
	trap 'rm -r -- "$$temporary"' EXIT && \
	$(PYTHON) -m compras_py.item_bundle --from-bundle "$(BUNDLE)" --output "$$temporary/tenders.csv" && \
	$(PYTHON) -m compras_py.train --data "$$temporary/tenders.csv" --reference data/model.json.gz --output "$$temporary/model.json.gz" && \
	$(PYTHON) -m compras_py.evaluate --data "$$temporary/tenders.csv" --split q2 --verify-counts --output "$$temporary/q2.json"

reproduce-items:
	@test -n "$(BUNDLE)" && test -n "$(OUTPUT)" || { echo "Set BUNDLE and OUTPUT for the item-model refit."; exit 2; }
	$(PYTHON) -m compras_py.item_train --bundle "$(BUNDLE)" --output-dir "$(OUTPUT)"

reproduce:
	@temporary=$$(mktemp -d) && \
	trap 'rm -r -- "$$temporary"' EXIT && \
	$(PYTHON) -m compras_py.train --reference data/model.json.gz --output "$$temporary/model.json.gz"
	$(PYTHON) -m compras_py.pack_browser_model --verify
	$(PYTHON) -m compras_py.evaluate --split q2 --verify
	$(PYTHON) -m compras_py.evaluate --split q3 --verify
	COMPRAS_HISTORICAL_TITLE_PARITY=1 $(PYTHON) -m unittest discover -s tests -p test_model.py -k compact_browser_model_matches_reference_decisions

browser-model:
	$(PYTHON) -m compras_py.pack_browser_model

serve:
	$(PYTHON) -m http.server 8000 --directory site
