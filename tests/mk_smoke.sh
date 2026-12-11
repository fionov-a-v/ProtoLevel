#!/usr/bin/env bash
# Пересобирает tests/ui-smoke.html из index.html. Запуск из любой папки: bash tests/mk_smoke.sh
cd "$(dirname "$0")/.." || exit 1
sed -e 's#"three": "./vendor/three/build/three.module.min.js"#"three": "./three-nogl.js"#' \
    -e 's#"three/addons/": "./vendor/three/examples/jsm/"#"three/addons/": "../vendor/three/examples/jsm/"#' \
    -e 's#href="css/app.css"#href="../css/app.css"#' -e 's#src="js/main.js"#src="../js/main.js"#' \
    -e 's#href="manifest.webmanifest"#href="../manifest.webmanifest"#' -e 's#href="icons/#href="../icons/#g' \
    -e "s#register('./sw.js')#register('../sw.js')#" \
    -e 's#<title>ProtoLevel — эскизы игровых миров</title>#<title>ТЕСТ без 3D — ProtoLevel</title>#' \
    -e 's#<main id="viewport">#<main id="viewport"><div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:\#ff8a80;font:600 16px system-ui;text-align:center;padding:20px;pointer-events:none">Тестовая страница без 3D-рендера (заглушка WebGL).<br>Сам редактор: http://127.0.0.1:5173/</div>#' \
    -e "s|<script type=\"importmap\">|<script>window.PL_FAKE_WEBGL = true;</script>\n<script type=\"importmap\">|" \
    index.html > tests/ui-smoke.html
