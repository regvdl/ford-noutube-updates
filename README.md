# ford-noutube-updates

Публични автоматични процеси за приложението Ford OBD в колата. Хранилището не съдържа кода на приложението, APK или ключове.

## Филтри за реклами в YouTube (основен режим)

[Update YouTube filters](../../actions/workflows/update-filters.yml) се изпълнява на всеки 6 часа, ръчно от **Actions → Run workflow** и при промяна на `scripts/` или `engine/`.

1. [`scripts/compile-uassets.mjs`](scripts/compile-uassets.mjs) изтегля най-новата ревизия на uBlock Origin [uAssets](https://github.com/uBlockOrigin/uAssets) (`filters/filters.txt` и `filters/quick-fixes.txt`) и превръща правилата за m.youtube.com в данни: пътища за премахване (`json-prune`), правила по URL (`json-prune-fetch-response`) и константи (`set … undefined`). Не се изпълнява чужд код.
2. [`scripts/rules.test.mjs`](scripts/rules.test.mjs) прилага новите правила със същия двигател като приложението ([`engine/`](engine/ford-youtube-document-start.js)) и проверява, че рекламите се махат, а клипът остава.
3. [`scripts/publish-rules.mjs`](scripts/publish-rules.mjs) публикува [`rules/ford-youtube-rules.json`](rules/ford-youtube-rules.json) само ако филтрирането наистина се е променило.

Колата проверява файла във фонов режим 90 секунди след старт и после на всеки 6 часа. Приема го само ако минава строга проверка и е по-нов от правилата в APK. Новите правила важат от следващото зареждане на YouTube.

Ако uAssets промени формата си така, че компилаторът или тестът не го разбират, изпълнението става червено (GitHub изпраща имейл), нищо не се публикува и колата продължава с последните добри правила.

Правилата на uAssets са под лиценз GPL-3.0 ([`rules/uassets-license.txt`](rules/uassets-license.txt)).

## NouTube

NouTube вече е само **резервен режим** в приложението: включва се ръчно от Настройки → Видео или автоматично, ако WebView в мултимедията не поддържа нужната функция.

## Диагностика

[Check public YouTube ad controls](../../actions/workflows/check-public-youtube.yml) се изпълнява всеки вторник. Chrome отваря публични клипове без филтър и отчита дали има реклами за сравнение. Зелената отметка означава, че диагностиката е изпълнена, а не че рекламите са блокирани.
