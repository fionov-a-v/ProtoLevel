#!/usr/bin/env python3
"""Локальный сервер ProtoLevel без кэширования.

Обычный `python3 -m http.server` разрешает браузеру кэшировать JS-модули, и после
обновления редактора браузер может смешать старые и новые файлы (чёрный экран).
Этот сервер запрещает кэш, поэтому всегда загружается актуальная версия.

Запуск:  python3 serve.py            → http://127.0.0.1:5173
         python3 serve.py 8080
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript',
                      '.webmanifest': 'application/manifest+json'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
    root = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(NoCacheHandler, directory=root)
    with http.server.ThreadingHTTPServer(('127.0.0.1', port), handler) as srv:
        print(f'ProtoLevel: http://127.0.0.1:{port}  (Ctrl+C — остановить)')
        srv.serve_forever()


if __name__ == '__main__':
    main()
