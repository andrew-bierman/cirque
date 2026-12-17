{
  "nbformat": 4,
  "nbformat_minor": 5,
  "metadata": {
    "jupytext": {
      "notebook_metadata_filter": "-all",
      "cell_metadata_filter": "-all",
      "text_representation": {
        "extension": ".md",
        "format_name": "markdown"
      }
    },
    "kernelspec": {
      "name": "python3",
      "language": "python",
      "display_name": "Python 3 (ipykernel)"
    }
  },
  "cells": [
    {
      "id": "29b357ba",
      "cell_type": "markdown",
      "source": "# Cirque-3.2-Edge-Global-Residual (Kuchera Residual Teacher) vs Cirque-3.0-Edge-Global\n\n- **Dataset `v6_10yr`**: `151,976` rows across `292` stations\n- **Teacher OOF CRPS**: `3.1007 cm`\n- **Best Seed**: `314` (cal pinball `1.65594`)\n- **Artifact Size**: `270.06 KB`\n- **Promote Gate**: `PASS`\n\n| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |\n| --- | --- | ---: | ---: | ---: |\n| v4 (n=11,886) | Cirque-3.0-Edge-Global | 3.3147 | 4.9749 | 80.9% |\n| v4 (n=11,886) | Cirque-3.2-Edge-Global-Residual | 3.2938 | 4.9324 | 81.0% |\n| v5 (n=15,074) | Cirque-3.0-Edge-Global | 3.1465 | 4.7508 | 81.6% |\n| v5 (n=15,074) | Cirque-3.2-Edge-Global-Residual | 3.1218 | 4.7120 | 81.3% |\n| v6 (n=15,074) | Cirque-3.0-Edge-Global | 3.1465 | 4.7508 | 81.6% |\n| v6 (n=15,074) | Cirque-3.2-Edge-Global-Residual | 3.1218 | 4.7120 | 81.3% |",
      "metadata": {}
    }
  ]
}