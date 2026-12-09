# Cloud Run 映像（技術說明）
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TZ=Asia/Taipei
COPY pyproject.toml ./
COPY fit360 ./fit360
RUN pip install --no-cache-dir ".[web]"
COPY web ./web
CMD exec uvicorn web.app:app --host 0.0.0.0 --port ${PORT:-8080}
