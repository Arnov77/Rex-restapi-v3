FROM python:3.11-slim

WORKDIR /app

# Dependencies first, so editing the service doesn't reinstall them.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Where the service writes the downloaded tracks. docker-compose mounts this
# same path into the api container so /api/downloader/deezload/file/:id can
# serve the file (see DEEZLOAD_DOWNLOAD_DIR there).
ENV DEEZLOAD_DOWNLOAD_DIR=/downloads

EXPOSE 8001

# 0.0.0.0 because the api reaches this container over the compose network.
CMD ["uvicorn", "deezload_service:app", "--host", "0.0.0.0", "--port", "8001"]
