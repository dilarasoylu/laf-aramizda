#!/usr/bin/env python3
"""Optional zero-dependency local Wi-Fi server for Laf Aramızda.

Run on any laptop connected to the same Wi-Fi as your friends' phones:
    python3 serve.py

Serves the static game files AND a fast in-memory room relay at /api/room/<id>,
so you can play completely on local Wi-Fi with zero external services.
"""

from __future__ import annotations

import json
import os
import socket
import sys
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parent


class RoomBroker:
  def __init__(self) -> None:
    self._lock = threading.Lock()
    self._cond = threading.Condition(self._lock)
    # topic_id -> {"seq": int, "events": list[(seq, token)], "state": (seq, token) | None}
    self._rooms: dict[str, dict] = {}

  def _get_room(self, topic_id: str) -> dict:
    room = self._rooms.get(topic_id)
    if room is None:
      room = {"seq": 0, "events": [], "state": None, "updated": time.time()}
      self._rooms[topic_id] = room
    return room

  def publish(self, topic_id: str, token: str, retain_state: bool) -> int:
    with self._cond:
      room = self._get_room(topic_id)
      room["seq"] += 1
      seq = room["seq"]
      room["updated"] = time.time()
      if retain_state:
        room["state"] = (seq, token)
      else:
        room["events"].append((seq, token))
        if len(room["events"]) > 300:
          room["events"] = room["events"][-200:]
      self._cond.notify_all()
      return seq

  def poll(self, topic_id: str, since: int, timeout: float = 12.0) -> tuple[int, list[str]]:
    deadline = time.time() + timeout
    with self._cond:
      while True:
        room = self._get_room(topic_id)
        msgs: list[str] = []
        if room["state"] is not None:
          st_seq, st_tok = room["state"]
          if st_seq > since:
            msgs.append(st_tok)
        for ev_seq, ev_tok in room["events"]:
          if ev_seq > since:
            msgs.append(ev_tok)
        if msgs:
          return room["seq"], msgs

        remaining = deadline - time.time()
        if remaining <= 0:
          return room["seq"], []
        self._cond.wait(timeout=remaining)


BROKER = RoomBroker()


class GameHandler(SimpleHTTPRequestHandler):
  def __init__(self, *args, **kwargs):
    super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

  def log_message(self, format: str, *args) -> None:  # noqa: A002
    # Quiet request logs except errors
    if args and str(args[1]).startswith(("4", "5")):
      super().log_message(format, *args)

  def _send_json(self, payload: dict, status: int = HTTPStatus.OK) -> None:
    body = json.dumps(payload).encode("utf-8")
    self.send_response(status)
    self.send_header("Content-Type", "application/json; charset=utf-8")
    self.send_header("Cache-Control", "no-store")
    self.send_header("Content-Length", str(len(body)))
    self.end_headers()
    self.wfile.write(body)

  def do_GET(self) -> None:
    parsed = urlparse(self.path)
    if parsed.path == "/api/health":
      self._send_json({"ok": True, "mode": "local-relay"})
      return

    if parsed.path.startswith("/api/room/"):
      topic_id = parsed.path[len("/api/room/") :].strip("/")
      qs = parse_qs(parsed.query)
      try:
        since = int(qs.get("since", ["0"])[0])
      except ValueError:
        since = 0
      seq, messages = BROKER.poll(topic_id, since=since, timeout=12.0)
      self._send_json({"seq": seq, "messages": messages})
      return

    super().do_GET()

  def do_POST(self) -> None:
    parsed = urlparse(self.path)
    if not parsed.path.startswith("/api/room/"):
      self._send_json({"error": "not_found"}, HTTPStatus.NOT_FOUND)
      return

    topic_id = parsed.path[len("/api/room/") :].strip("/")
    length = int(self.headers.get("Content-Length", "0"))
    if length <= 0 or length > 256_000:
      self._send_json({"error": "invalid_payload"}, HTTPStatus.BAD_REQUEST)
      return

    try:
      data = json.loads(self.rfile.read(length).decode("utf-8"))
      token = str(data.get("token", ""))
      retain_state = bool(data.get("retainState", False))
    except Exception:
      self._send_json({"error": "bad_json"}, HTTPStatus.BAD_REQUEST)
      return

    if not token:
      self._send_json({"error": "empty_token"}, HTTPStatus.BAD_REQUEST)
      return

    seq = BROKER.publish(topic_id, token, retain_state=retain_state)
    self._send_json({"ok": True, "seq": seq})


def get_lan_ip() -> str:
  try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(("8.8.8.8", 80))
    ip = s.getsockname()[0]
    s.close()
    return ip
  except Exception:
    return "127.0.0.1"


def main() -> None:
  port = int(os.environ.get("PORT", sys.argv[1] if len(sys.argv) > 1 else "8080"))
  server = ThreadingHTTPServer(("0.0.0.0", port), GameHandler)
  lan_ip = get_lan_ip()
  print("\n  Laf Aramızda — Yerel Wi-Fi Sunucusu")
  print(f"  Bu cihaz:     http://localhost:{port}/")
  print(f"  Telefonlar:   http://{lan_ip}:{port}/")
  print("  Durdurmak için Ctrl+C\n")
  try:
    server.serve_forever()
  except KeyboardInterrupt:
    print("\nKapatıldı.")


if __name__ == "__main__":
  main()
