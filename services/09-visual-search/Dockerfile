FROM python:3.12-slim
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends curl libglib2.0-0 libgl1 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt

COPY app.py engine.py tiny_encoder.py regions.py detect.py start.sh ./
COPY static ./static
COPY fixtures ./fixtures
COPY models/tiny_siglip_student.pt ./models/tiny_siglip_student.pt
COPY models/chinese_clip_vit_b16_fp16/*.json ./models/chinese_clip_vit_b16_fp16/

# 首次启动时若 models/chinese_clip_vit_b16_fp16/model.safetensors 不存在，start.sh 将自动从 GitHub Release 下载并校验 SHA-256；
# 若处于纯离线环境下载失败，则自动退回内置 13.64 MiB 轻量蒸馏档（Tiny-SigLIP）并打印提示。
RUN chmod +x /app/start.sh

ENV PORT=3146 \
    RETRIEVAL_MODE=chinese_clip \
    CHINESE_CLIP_MODEL_URL=https://github.com/37chengshan/saig-09-text-image-search/releases/download/v1.1-chinese-clip/model.safetensors

EXPOSE 3146
HEALTHCHECK --interval=20s --timeout=5s --start-period=60s CMD curl -fsS http://127.0.0.1:3146/health || exit 1
CMD ["bash", "start.sh"]
