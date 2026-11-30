PYTHON ?= python
export PYTHONPATH := src
export OPENBLAS_NUM_THREADS := 2
export OMP_NUM_THREADS := 2

.PHONY: test reproduce browser-model serve

test:
	$(PYTHON) -m unittest discover -s tests -p 'test_*.py' -v

reproduce:
	@temporary=$$(mktemp -d) && \
	trap 'rm -r -- "$$temporary"' EXIT && \
	$(PYTHON) -m compras_py.train --reference data/model.json.gz --output "$$temporary/model.json.gz"
	$(PYTHON) -m compras_py.pack_browser_model --verify
	$(PYTHON) -m compras_py.evaluate --split q2 --verify
	$(PYTHON) -m compras_py.evaluate --split q3 --verify

browser-model:
	$(PYTHON) -m compras_py.pack_browser_model

serve:
	$(PYTHON) -m http.server 8000 --directory site
