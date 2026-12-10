# Shared Ledger model service: seasonal-median-v1 (CPU only, no model weights).
# Intended limits in compose: 512 MiB memory, 1 CPU, one Uvicorn worker.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt && useradd --system --uid 10001 model
COPY app ./app
USER model
EXPOSE 8000

# Provide the credential as a Docker secret: MODEL_TOKEN_FILE=/run/secrets/model_token
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD python -c "import os,urllib.request as u; t=open(os.environ['MODEL_TOKEN_FILE']).read().strip() if os.environ.get('MODEL_TOKEN_FILE') else os.environ.get('MODEL_TOKEN',''); r=u.urlopen(u.Request('http://127.0.0.1:8000/internal/v1/health',headers={'Authorization':'Bearer '+t}),timeout=2); exit(0 if b'READY' in r.read() else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
