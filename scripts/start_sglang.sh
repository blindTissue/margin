#!/usr/bin/env bash
# Launch SGLang on NVIDIA DGX Spark (GB10, sm_121, aarch64, 128 GB unified memory)
# for margin-chat with --enable-cache-report and FP8 KV cache (never --kv-cache-dtype nvfp4 on sm_121).
#
# Usage:
#   ./scripts/start_sglang.sh                  # Official RadixArk/Qwen4-35B-A3B-NVFP4 + DFlash2 (default)
#   ./scripts/start_sglang.sh --mtp            # Official RadixArk/Qwen4-35B-A3B-NVFP4 + built-in NEXTN MTP
#   ./scripts/start_sglang.sh --fp8            # Fallback: Qwen/Qwen4-35B-A3B-FP8
#   ./scripts/start_sglang.sh --local-cached   # Offline fallback: cached RadixArk/Qwen3.8-27B-NVFP4
set -euo pipefail

MODE="${1:-nvfp4}"
PORT="${PORT:-30000}"
CONTAINER_NAME="${CONTAINER_NAME:-margin-sglang}"
HF_CACHE="${HF_CACHE:-$HOME/.cache/huggingface}"
SGLANG_CACHE="${SGLANG_CACHE:-$HOME/.cache/margin-sglang}"
mkdir -p "$HF_CACHE" "$SGLANG_CACHE"

docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

case "$MODE" in
  nvfp4|--nvfp4|dflash2|--dflash2)
    # Official SGLang Qwen4-35B-A3B DGX Spark NVFP4 + DFlash2 recipe (cookbook section 2.2)
    IMAGE="${SGLANG_IMAGE:-lmsysorg/sglang:dev-cu13}"
    MODEL="RadixArk/Qwen4-35B-A3B-NVFP4"
    DRAFT="RadixArk/Qwen4-35B-A3B-Dflash2"
    echo "Starting $MODEL + DFlash2 ($IMAGE) on port $PORT..."
    exec docker run -d --name "$CONTAINER_NAME" --gpus all \
      --memory 100g --memory-swap 100g --shm-size 16g --network host --ipc=host \
      -e TORCHINDUCTOR_CACHE_DIR=/cache/inductor \
      -v "$SGLANG_CACHE":/cache \
      -v "$HF_CACHE":/root/.cache/huggingface \
      "$IMAGE" \
      python3 -m sglang.launch_server \
        --trust-remote-code \
        --model-path "$MODEL" \
        --served-model-name Qwen4-35B-A3B \
        --tp-size 1 \
        --no-ple-offload-embedding \
        --mem-fraction-static 0.65 \
        --qsa-indexer-dtype fp8_e4m3 \
        --linear-attn-prefill-backend flashinfer \
        --linear-attn-decode-backend flashinfer \
        --mamba-ssm-dtype bfloat16 \
        --speculative-algorithm DFLASH \
        --speculative-draft-model-path "$DRAFT" \
        --speculative-dflash-block-size 8 \
        --speculative-draft-kv-cache-dtype bf16 \
        --speculative-use-block-verification \
        --hybrid-cache-checkpoints-level 3 \
        --strip-thinking-cache \
        --reasoning-parser qwen4 \
        --tool-call-parser qwen4 \
        --enable-cache-report \
        --host 0.0.0.0 --port "$PORT"
    ;;

  mtp|--mtp)
    # Official SGLang Qwen4-35B-A3B DGX Spark NVFP4 + built-in NEXTN MTP recipe
    IMAGE="${SGLANG_IMAGE:-lmsysorg/sglang:dev-cu13}"
    MODEL="RadixArk/Qwen4-35B-A3B-NVFP4"
    echo "Starting $MODEL + NEXTN MTP ($IMAGE) on port $PORT..."
    exec docker run -d --name "$CONTAINER_NAME" --gpus all \
      --memory 100g --memory-swap 100g --shm-size 16g --network host --ipc=host \
      -e TORCHINDUCTOR_CACHE_DIR=/cache/inductor \
      -v "$SGLANG_CACHE":/cache \
      -v "$HF_CACHE":/root/.cache/huggingface \
      "$IMAGE" \
      python3 -m sglang.launch_server \
        --trust-remote-code \
        --model-path "$MODEL" \
        --served-model-name Qwen4-35B-A3B \
        --tp-size 1 \
        --no-ple-offload-embedding \
        --mem-fraction-static 0.65 \
        --kv-cache-dtype fp8_e4m3 \
        --qsa-indexer-dtype fp8_e4m3 \
        --linear-attn-prefill-backend flashinfer \
        --linear-attn-decode-backend flashinfer \
        --mamba-ssm-dtype bfloat16 \
        --speculative-algorithm NEXTN \
        --speculative-num-steps 3 \
        --speculative-eagle-topk 1 \
        --speculative-num-draft-tokens 4 \
        --hybrid-cache-checkpoints-level 3 \
        --strip-thinking-cache \
        --reasoning-parser qwen4 \
        --tool-call-parser qwen4 \
        --enable-cache-report \
        --host 0.0.0.0 --port "$PORT"
    ;;

  fp8|--fp8)
    # Official SGLang Qwen4-35B-A3B DGX Spark FP8 fallback recipe (cookbook section 2.2)
    IMAGE="${SGLANG_IMAGE:-lmsysorg/sglang:dev-cu13}"
    MODEL="Qwen/Qwen4-35B-A3B-FP8"
    echo "Starting $MODEL ($IMAGE) on port $PORT..."
    exec docker run -d --name "$CONTAINER_NAME" --gpus all \
      --memory 100g --memory-swap 100g --shm-size 16g --network host --ipc=host \
      -e TORCHINDUCTOR_CACHE_DIR=/cache/inductor \
      -v "$SGLANG_CACHE":/cache \
      -v "$HF_CACHE":/root/.cache/huggingface \
      "$IMAGE" \
      python3 -m sglang.launch_server \
        --trust-remote-code \
        --model-path "$MODEL" \
        --served-model-name Qwen4-35B-A3B \
        --tp-size 1 \
        --mem-fraction-static 0.60 \
        --kv-cache-dtype fp8_e4m3 \
        --qsa-indexer-dtype fp8_e4m3 \
        --linear-attn-prefill-backend flashinfer \
        --linear-attn-decode-backend flashinfer \
        --mamba-ssm-dtype bfloat16 \
        --hybrid-cache-checkpoints-level 3 \
        --strip-thinking-cache \
        --chunked-prefill-size 8192 \
        --disable-flashinfer-autotune \
        --reasoning-parser qwen4 \
        --tool-call-parser qwen4 \
        --enable-cache-report \
        --host 0.0.0.0 --port "$PORT"
    ;;

  local-cached|--local-cached)
    # Offline fallback using the pre-cached local SGLang image + RadixArk/Qwen3.8-27B-NVFP4
    IMAGE="${SGLANG_LOCAL_IMAGE:-lmsysorg/sglang@sha256:d6e7288627be8b02be88e4bba38e73f6d50e2826869f753c13a4c4385ab3eda9}"
    MODEL="RadixArk/Qwen3.8-27B-NVFP4"
    REV="52d1adc5f38aa5ebf099c29ed7025ba34cfbb854"
    echo "Starting offline cached $MODEL on port $PORT..."
    exec docker run -d --name "$CONTAINER_NAME" --gpus all \
      --memory 100g --memory-swap 100g --shm-size 16g --network host --ipc=host \
      -e HF_HUB_OFFLINE=1 \
      -v "$HF_CACHE":/root/.cache/huggingface \
      "$IMAGE" \
      python3 -m sglang.launch_server \
        --trust-remote-code \
        --model-path "$MODEL" \
        --revision "$REV" \
        --served-model-name Qwen3.8-27B-NVFP4 \
        --tp-size 1 \
        --mem-fraction-static 0.55 \
        --kv-cache-dtype fp8_e4m3 \
        --attention-backend flashinfer \
        --chunked-prefill-size 8192 \
        --disable-prefill-cuda-graph --cuda-graph-max-bs 8 \
        --disable-flashinfer-autotune \
        --mamba-radix-cache-strategy extra_buffer --mamba-ssm-dtype bfloat16 \
        --max-mamba-cache-size 96 --max-running-requests 8 \
        --reasoning-parser qwen3 \
        --enable-cache-report \
        --host 0.0.0.0 --port "$PORT"
    ;;

  *)
    echo "Unknown mode: $MODE (expected: nvfp4 | --mtp | --fp8 | --local-cached)" >&2
    exit 1
    ;;
esac
