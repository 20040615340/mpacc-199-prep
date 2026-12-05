#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BYOK 学习沙盒 · 本地服务（纯标准库，无第三方依赖）

为什么需要这个服务：
  1. 浏览器不能直接写 D 盘 —— 保存配置必须有个本地进程代劳；
  2. 浏览器直连第三方接口常被跨域（CORS）拦下 —— 由本地服务转发就不会；
  3. 状态码、耗时、原始返回体都能原样拿到，方便观察。

对外接口：
  GET  /                 前端页面
  GET  /api/health       存活检查
  POST /api/test         用填写的地址 + Key 请求 {base}/models
  POST /api/vision       图片理解：把图片 base64 内联进对话
  POST /api/transcribe   语音转写：multipart 上传到 {base}/audio/transcriptions
  POST /api/save         把整份配置写入 D:\\BYOK\\config.json
  GET  /api/config       读回已保存的配置（页面启动时自动带出）
  POST /api/clear        删除已保存的配置文件
"""

import argparse
import base64
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ---------------------------------------------------------------- 常量

WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
SAVE_DIR = r"D:\BYOK"                       # 配置落盘目录
CONFIG_FILE = os.path.join(SAVE_DIR, "config.json")
BACKUP_FILE = os.path.join(SAVE_DIR, "config.last.json")

MAX_BODY = 1024 * 1024                      # 普通请求体上限 1MB
MAX_IMAGE_B64 = 11 * 1024 * 1024            # 图片 base64 上限（约 8MB 原图）
MAX_AUDIO_BYTES = 25 * 1024 * 1024          # 音频上限（Whisper 官方 25MB）
MODELS_TIMEOUT = 20                         # 拉模型列表的超时（秒）
MEDIA_TIMEOUT = 90                          # 图片/音频请求超时（秒）
CHAT_TIMEOUT = 120                          # 文本对话超时（秒）

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}


# ---------------------------------------------------------------- 工具

def norm_base(url):
    """把用户填的地址整理成可直接拼 /models 的形式。

    去掉尾部斜杠、去掉误粘贴的端点后缀；只填域名时补 /v1。
    """
    u = re.sub(r"\s+", "", str(url or ""))
    u = u.rstrip("/")
    u = re.sub(r"/(models|chat/completions|messages)$", "", u, flags=re.I)
    if re.match(r"^https?://[^/]+$", u, flags=re.I):
        u += "/v1"
    return u.rstrip("/")


def headers_for(protocol, api_key):
    """不同协议的鉴权头不一样：OpenAI 系用 Bearer，Anthropic 用 x-api-key。"""
    if protocol == "anthropic":
        return {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "Accept": "application/json",
        }
    return {
        "Authorization": "Bearer " + api_key,
        "Accept": "application/json",
    }


def extract_models(payload):
    """各家返回结构略有差异，统一抽成 id 字符串数组。"""
    arr = []
    if isinstance(payload, list):
        arr = payload
    elif isinstance(payload, dict):
        for key in ("data", "models", "result"):
            val = payload.get(key)
            if isinstance(val, list):
                arr = val
                break
            if isinstance(val, dict) and isinstance(val.get("data"), list):
                arr = val["data"]
                break

    out, seen = [], set()
    for item in arr:
        if isinstance(item, str):
            mid = item
        elif isinstance(item, dict):
            mid = item.get("id") or item.get("name") or item.get("model")
        else:
            mid = None
        if not mid:
            continue
        mid = str(mid)
        if mid in seen:
            continue
        seen.add(mid)
        out.append(mid)
    return sorted(out)


def explain_status(code, body):
    """把状态码翻译成人能看懂的一句话。这是 BYOK 调试里最省时间的部分。"""
    if code in (401, 403):
        return "API Key 无效或没有该接口权限（HTTP %d）。确认 Key 复制完整、未过期、已开通对应模型。" % code
    if code == 404:
        return "地址不对（HTTP 404）。确认 Base URL 是否漏写 /v1，或该服务不提供 /models 接口。"
    if code == 429:
        return "请求过于频繁或余额不足（HTTP 429）。稍后重试，或去服务商后台看额度。"
    if code == 400:
        return "请求参数被拒绝（HTTP 400）。检查协议选择是否和地址匹配。"
    if code >= 500:
        return "服务端错误（HTTP %d），不是你的问题，稍后重试。" % code
    snippet = (body or "").strip().replace("\n", " ")[:120]
    return "请求被拒绝（HTTP %d）%s" % (code, ("：" + snippet) if snippet else "。")


def explain_network(err):
    reason = getattr(err, "reason", err)
    text = str(reason)
    if "timed out" in text.lower():
        return "连接超时：地址、网络或代理不通。"
    if "certificate" in text.lower() or "ssl" in text.lower():
        return "TLS/证书错误：地址可能是 http，或需要代理。"
    if "name or service not known" in text.lower() or "getaddrinfo" in text.lower():
        return "域名解析失败：检查地址拼写。"
    return "无法连接：%s" % text[:160]


def model_ids(cfg):
    return [m for m in (cfg.get("models") or []) if isinstance(m, str)]


# ---------------------------------------------------------------- 多模态

def http_post(url, headers, body, timeout=MEDIA_TIMEOUT):
    """POST 一段已编码好的 body，返回 (status, raw_bytes)。HTTP 错误也当正常结果返回。"""
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(4 * 1024 * 1024)
    except urllib.error.HTTPError as e:
        try:
            return e.code, e.read(128 * 1024)
        except Exception:
            return e.code, b""


def http_post_json(url, headers, payload, timeout=MEDIA_TIMEOUT):
    h = dict(headers)
    h["Content-Type"] = "application/json"
    return http_post(url, h, json.dumps(payload, ensure_ascii=False).encode("utf-8"), timeout)


def extract_chat_text(payload, protocol):
    """从两种协议的返回里取正文。"""
    if not isinstance(payload, dict):
        return ""
    if protocol == "anthropic":
        blocks = payload.get("content") or []
        return "".join(b.get("text", "") for b in blocks if isinstance(b, dict)).strip()
    choices = payload.get("choices") or []
    if not choices:
        return str(payload.get("text") or "").strip()
    msg = choices[0].get("message") or {}
    content = msg.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        return "".join(
            p.get("text", "") for p in content
            if isinstance(p, dict) and p.get("type") in ("text", "output_text")
        ).strip()
    return str(choices[0].get("text") or "").strip()


def run_chat(cfg):
    """纯文本对话：给备考软件的 AI 点评用。与多模态共用同一套配置。"""
    base = norm_base(cfg.get("baseUrl"))
    model = str(cfg.get("model") or "").strip()
    messages = cfg.get("messages") or []
    max_tokens = int(cfg.get("maxTokens") or 1200)
    protocol = cfg.get("protocol") or "openai"

    def bad(msg):
        return {"ok": False, "status": 0, "ms": 0, "requestUrl": "", "text": "", "error": msg, "snippet": ""}

    if not base:
        return bad("还没填接口地址。")
    if not model:
        return bad("还没选默认模型。")
    if not isinstance(messages, list) or not messages:
        return bad("没有要发送的内容。")

    url = base + ("/messages" if protocol == "anthropic" else "/chat/completions")
    if protocol == "anthropic":
        sys_text = "\n".join(
            str(m.get("content") or "") for m in messages
            if isinstance(m, dict) and m.get("role") == "system"
        ).strip()
        payload = {
            "model": model,
            "max_tokens": max_tokens,
            "messages": [m for m in messages if isinstance(m, dict) and m.get("role") != "system"],
        }
        if sys_text:
            payload["system"] = sys_text
    else:
        payload = {"model": model, "max_tokens": max_tokens, "messages": messages}

    headers = headers_for(protocol, cfg.get("apiKey") or "")
    headers["User-Agent"] = "BYOK-Lab/1.0"

    started = time.perf_counter()
    try:
        status, raw = http_post_json(url, headers, payload, timeout=CHAT_TIMEOUT)
    except Exception as e:
        return {"ok": False, "status": 0, "ms": int((time.perf_counter() - started) * 1000),
                "requestUrl": url, "text": "", "error": explain_network(e), "snippet": ""}

    ms = int((time.perf_counter() - started) * 1000)
    text_raw = raw.decode("utf-8", "replace")
    if status != 200:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": explain_status(status, text_raw), "snippet": text_raw[:500]}

    try:
        parsed = json.loads(text_raw)
    except json.JSONDecodeError:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": "返回的不是 JSON，可能连到了网页而不是 API 端点。", "snippet": text_raw[:500]}

    out = extract_chat_text(parsed, protocol)
    if not out:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": "模型返回了空内容，换一个模型再试。", "snippet": text_raw[:400]}
    return {"ok": True, "status": status, "ms": ms, "requestUrl": url, "text": out,
            "error": "", "snippet": ""}


def media_error(code, body, kind):
    """多模态请求失败时，尽量指出「模型不支持」这类最常见原因。"""
    low = (body or "").lower()
    if code in (400, 422) and any(w in low for w in ("image", "vision", "modality", "multimodal", "audio", "file")):
        what = "图片" if kind == "vision" else "音频"
        return ("模型不接受%s输入（HTTP %d）。当前模型多半不是多模态模型，"
                "换成 gpt-4o / qwen-vl-max / glm-4v 这类支持%s的模型再试。" % (what, code, what))
    return explain_status(code, body)


def run_vision(cfg):
    """把一张图片以 base64 内联的方式发进对话，拿模型对图片的描述。"""
    base = norm_base(cfg.get("baseUrl"))
    model = str(cfg.get("model") or "").strip()
    prompt = str(cfg.get("prompt") or "").strip() or "请描述这张图片，并指出其中的关键信息。"
    mime = str(cfg.get("mime") or "image/png")
    data_b64 = str(cfg.get("data") or "")

    def bad(msg):
        return {"ok": False, "status": 0, "ms": 0, "requestUrl": "", "text": "", "error": msg, "snippet": ""}

    if not base:
        return bad("还没填接口地址。")
    if not model:
        return bad("先填视觉模型，例如 gpt-4o、qwen-vl-max、glm-4v。")
    if not data_b64:
        return bad("还没选图片。")
    if len(data_b64) > MAX_IMAGE_B64:
        return bad("图片太大（超过 8MB），换一张或先压缩。")

    protocol = cfg.get("protocol") or "openai"
    url = base + ("/messages" if protocol == "anthropic" else "/chat/completions")

    if protocol == "anthropic":
        payload = {
            "model": model,
            "max_tokens": 1200,
            "messages": [{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": mime, "data": data_b64}},
                {"type": "text", "text": prompt},
            ]}],
        }
    else:
        payload = {
            "model": model,
            "max_tokens": 1200,
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": "data:%s;base64,%s" % (mime, data_b64)}},
            ]}],
        }

    headers = headers_for(protocol, cfg.get("apiKey") or "")
    headers["User-Agent"] = "BYOK-Lab/1.0"

    started = time.perf_counter()
    try:
        status, raw = http_post_json(url, headers, payload)
    except Exception as e:
        return {"ok": False, "status": 0, "ms": int((time.perf_counter() - started) * 1000),
                "requestUrl": url, "text": "", "error": explain_network(e), "snippet": ""}

    ms = int((time.perf_counter() - started) * 1000)
    text_raw = raw.decode("utf-8", "replace")
    if status != 200:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": media_error(status, text_raw, "vision"), "snippet": text_raw[:500]}

    try:
        parsed = json.loads(text_raw)
    except json.JSONDecodeError:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": "返回的不是 JSON，可能连到了网页而不是 API 端点。", "snippet": text_raw[:500]}

    out = extract_chat_text(parsed, protocol)
    if not out:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": "模型返回了空内容，换一个视觉模型再试。", "snippet": text_raw[:500]}
    return {"ok": True, "status": status, "ms": ms, "requestUrl": url, "text": out,
            "error": "", "snippet": ""}


def build_multipart(fields, file_field, filename, content_type, file_bytes):
    """手写 multipart/form-data —— 标准库没有现成的编码器。"""
    boundary = "----BYOKLab" + uuid.uuid4().hex
    out = []
    for k, v in fields.items():
        out.append(("--%s\r\n" % boundary).encode())
        out.append(('Content-Disposition: form-data; name="%s"\r\n\r\n' % k).encode())
        out.append(str(v).encode("utf-8"))
        out.append(b"\r\n")
    out.append(("--%s\r\n" % boundary).encode())
    out.append(('Content-Disposition: form-data; name="%s"; filename="%s"\r\n' % (file_field, filename)).encode("utf-8"))
    out.append(("Content-Type: %s\r\n\r\n" % content_type).encode())
    out.append(file_bytes)
    out.append(b"\r\n")
    out.append(("--%s--\r\n" % boundary).encode())
    return b"".join(out), "multipart/form-data; boundary=%s" % boundary


def run_transcribe(cfg):
    """把音频文件发给 /audio/transcriptions，拿回文字。"""
    base = norm_base(cfg.get("baseUrl"))
    model = str(cfg.get("model") or "").strip() or "whisper-1"
    data_b64 = str(cfg.get("data") or "")
    filename = str(cfg.get("filename") or "audio.mp3")
    mime = str(cfg.get("mime") or "audio/mpeg")

    def bad(msg):
        return {"ok": False, "status": 0, "ms": 0, "requestUrl": "", "text": "", "error": msg, "snippet": ""}

    if not base:
        return bad("还没填接口地址。")
    if not data_b64:
        return bad("还没选音频。")
    try:
        audio = base64.b64decode(data_b64)
    except Exception:
        return bad("音频数据解码失败，重新选一次文件。")
    if len(audio) > MAX_AUDIO_BYTES:
        return bad("音频超过 25MB，剪短一点再试。")

    url = base + "/audio/transcriptions"
    fields = {"model": model, "response_format": "json"}
    if cfg.get("language"):
        fields["language"] = str(cfg.get("language"))
    body, ctype = build_multipart(fields, "file", filename, mime, audio)

    headers = {
        "Authorization": "Bearer " + (cfg.get("apiKey") or ""),
        "Content-Type": ctype,
        "User-Agent": "BYOK-Lab/1.0",
    }

    started = time.perf_counter()
    try:
        status, raw = http_post(url, headers, body)
    except Exception as e:
        return {"ok": False, "status": 0, "ms": int((time.perf_counter() - started) * 1000),
                "requestUrl": url, "text": "", "error": explain_network(e), "snippet": ""}

    ms = int((time.perf_counter() - started) * 1000)
    text_raw = raw.decode("utf-8", "replace")
    if status != 200:
        err = explain_status(status, text_raw)
        if status == 404:
            err = ("这个地址没有 /audio/transcriptions 接口（HTTP 404）。"
                   "语音转写要用 OpenAI 兼容的音频接口，跟聊天接口不是一回事。")
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": err, "snippet": text_raw[:500]}

    try:
        parsed = json.loads(text_raw)
        out = str(parsed.get("text") or "").strip() if isinstance(parsed, dict) else str(parsed)
    except json.JSONDecodeError:
        out = text_raw.strip()          # 有些实现直接返回纯文本

    if not out:
        return {"ok": False, "status": status, "ms": ms, "requestUrl": url, "text": "",
                "error": "接口通了，但没有返回转写文字。", "snippet": text_raw[:300]}
    return {"ok": True, "status": status, "ms": ms, "requestUrl": url, "text": out,
            "error": "", "snippet": ""}



def mask_key(key):
    key = str(key or "")
    if len(key) <= 10:
        return (key[:2] + "••••") if key else ""
    return key[:4] + "••••••" + key[-4:]


# ---------------------------------------------------------------- 业务

def run_test(cfg):
    """请求 {base}/models，返回真实状态码、耗时和模型列表。"""
    base = norm_base(cfg.get("baseUrl"))
    if not base:
        return {"ok": False, "status": 0, "ms": 0, "requestUrl": "",
                "modelCount": 0, "models": [], "error": "还没填接口地址。", "snippet": ""}
    if not re.match(r"^https?://", base, re.I):
        return {"ok": False, "status": 0, "ms": 0, "requestUrl": base,
                "modelCount": 0, "models": [], "error": "地址要以 http:// 或 https:// 开头。", "snippet": ""}

    key = cfg.get("apiKey") or ""
    protocol = cfg.get("protocol") or "openai"
    url = base + "/models"
    headers = headers_for(protocol, key)
    headers["User-Agent"] = "BYOK-Lab/1.0"

    started = time.perf_counter()
    try:
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=MODELS_TIMEOUT) as resp:
            raw = resp.read(2 * 1024 * 1024)
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = b""
        try:
            raw = e.read(64 * 1024)
        except Exception:
            pass
        ms = int((time.perf_counter() - started) * 1000)
        text = raw.decode("utf-8", "replace")
        return {"ok": False, "status": e.code, "ms": ms, "requestUrl": url,
                "modelCount": 0, "models": [],
                "error": explain_status(e.code, text), "snippet": text[:400]}
    except Exception as e:                      # 网络 / 证书 / 超时
        ms = int((time.perf_counter() - started) * 1000)
        return {"ok": False, "status": 0, "ms": ms, "requestUrl": url,
                "modelCount": 0, "models": [],
                "error": explain_network(e), "snippet": ""}

    ms = int((time.perf_counter() - started) * 1000)
    text = raw.decode("utf-8", "replace")
    try:
        payload = json.loads(text) if text.strip() else {}
    except json.JSONDecodeError:
        return {"ok": True, "status": status, "ms": ms, "requestUrl": url,
                "modelCount": 0, "models": [],
                "error": "接口通了，但返回的不是 JSON —— 可能连到了网页而不是 API 端点。",
                "snippet": text[:400]}

    models = extract_models(payload)
    return {
        "ok": status == 200,
        "status": status,
        "ms": ms,
        "requestUrl": url,
        "modelCount": len(models),
        "models": models,
        "error": "" if models else "接口可达，但没返回模型列表，可以手动填模型名。",
        "snippet": "" if models else text[:300],
    }


def write_config(payload):
    """原子写入 D:\\BYOK\\config.json，同时留一份上一版备份。"""
    os.makedirs(SAVE_DIR, exist_ok=True)

    record = {
        "app": "BYOK 学习沙盒",
        "version": 1,
        "savedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "savedAtUnix": int(time.time()),
        "notice": "本文件包含明文 API Key，仅供本机使用，请勿提交到代码仓库或分享给他人。",
        "baseUrl": norm_base(payload.get("baseUrl")) or str(payload.get("baseUrl") or ""),
        "rawBaseUrl": str(payload.get("baseUrl") or ""),
        "apiKey": str(payload.get("apiKey") or ""),
        "protocol": str(payload.get("protocol") or "openai"),
        "model": str(payload.get("model") or ""),
        "models": model_ids(payload),
        "modelCount": len(model_ids(payload)),
        "multimodal": payload.get("multimodal") if isinstance(payload.get("multimodal"), dict) else None,
        "lastTest": payload.get("lastTest") if isinstance(payload.get("lastTest"), dict) else None,
        # 多套配置一并落盘：profiles 里是全部，最外层的字段是当前这套，兼容只读单配置的旧脚本
        "activeId": str(payload.get("activeId") or ""),
        "profiles": payload.get("profiles") if isinstance(payload.get("profiles"), list) else None,
    }

    text = json.dumps(record, ensure_ascii=False, indent=2)
    tmp = CONFIG_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    if os.path.exists(CONFIG_FILE):
        try:
            os.replace(CONFIG_FILE, BACKUP_FILE)   # 留上一版，误保存可回退
        except OSError:
            pass
    os.replace(tmp, CONFIG_FILE)

    return {
        "ok": True,
        "path": CONFIG_FILE,
        "backupPath": BACKUP_FILE if os.path.exists(BACKUP_FILE) else "",
        "bytes": len(text.encode("utf-8")),
        "savedAt": record["savedAt"],
        "config": record,
    }


def read_config():
    if not os.path.exists(CONFIG_FILE):
        return {"ok": True, "exists": False, "path": CONFIG_FILE, "config": None}
    with open(CONFIG_FILE, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    return {"ok": True, "exists": True, "path": CONFIG_FILE, "config": cfg}


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "BYOKLab/1.0"
    protocol_version = "HTTP/1.1"

    # ---- 基础 ----
    def log_message(self, fmt, *args):
        sys.stdout.write("  %s  %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else str(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        # 允许本机页面（file:// 或已发布的 https 站点）跨域调用这个桥
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        # 预检请求：只回头，不带业务数据
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        # 已发布站点（https）访问 127.0.0.1 时，Chrome 的私有网络访问需要这个头
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False))

    def _body(self, limit=MAX_BODY):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > limit:
            raise ValueError("请求体过大（%.1f MB）" % (length / 1024 / 1024))
        return json.loads(self.rfile.read(length).decode("utf-8"))

    # ---- 静态文件 ----
    def _static(self, path):
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        full = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not full.startswith(WEB_DIR) or not os.path.isfile(full):
            self._send(404, "404 Not Found", "text/plain; charset=utf-8")
            return
        ext = os.path.splitext(full)[1].lower()
        with open(full, "rb") as f:
            self._send(200, f.read(), MIME.get(ext, "application/octet-stream"))

    # ---- 路由 ----
    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            self._json(200, {"ok": True, "saveDir": SAVE_DIR})
            return
        if path == "/api/config":
            try:
                self._json(200, read_config())
            except Exception as e:
                self._json(500, {"ok": False, "error": "读取配置失败：%s" % e})
            return
        self._static(path)

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        limit = 40 * 1024 * 1024 if path in ("/api/vision", "/api/transcribe") else MAX_BODY
        try:
            payload = self._body(limit)
        except Exception as e:
            self._json(400, {"ok": False, "error": "请求体解析失败：%s" % e})
            return

        if path == "/api/test":
            if not payload.get("apiKey"):
                self._json(200, {"ok": False, "status": 0, "ms": 0, "requestUrl": "",
                                 "modelCount": 0, "models": [],
                                 "error": "还没填 API Key。", "snippet": ""})
                return
            self._json(200, run_test(payload))
            return

        if path == "/api/save":
            try:
                self._json(200, write_config(payload))
            except OSError as e:
                self._json(500, {"ok": False, "error": "写入 %s 失败：%s" % (CONFIG_FILE, e)})
            return

        if path == "/api/vision":
            self._json(200, run_vision(payload))
            return

        if path == "/api/chat":
            self._json(200, run_chat(payload))
            return

        if path == "/api/transcribe":
            self._json(200, run_transcribe(payload))
            return

        if path == "/api/clear":
            removed = []
            for f in (CONFIG_FILE, BACKUP_FILE):
                if os.path.exists(f):
                    try:
                        os.remove(f)
                        removed.append(f)
                    except OSError:
                        pass
            self._json(200, {"ok": True, "removed": removed})
            return

        self._json(404, {"ok": False, "error": "未知接口"})


def main():
    ap = argparse.ArgumentParser(description="BYOK 学习沙盒本地服务")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-open", action="store_true", help="启动后不自动打开浏览器")
    args = ap.parse_args()

    port = args.port
    httpd = None
    for _ in range(10):                       # 端口被占用就顺延
        try:
            httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            port += 1
    if httpd is None:
        print("没有可用端口，启动失败。")
        return 1

    url = "http://127.0.0.1:%d/" % port
    os.makedirs(SAVE_DIR, exist_ok=True)
    print("=" * 58)
    print("  BYOK 学习沙盒已启动")
    print("  页面地址 : %s" % url)
    print("  配置落盘 : %s" % CONFIG_FILE)
    print("  停止服务 : Ctrl + C")
    print("=" * 58)

    if not args.no_open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
