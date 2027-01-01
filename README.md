# ford-noutube-updates

Автоматично обновяване на NouTube (блокиране на реклами и фонов режим в YouTube) за
приложението Ford OBD в колата, без да се инсталира нов APK.

## Как работи

1. На всеки 6 часа (минута 17 UTC) GitHub Actions (`.github/workflows/update.yml`) изтегля **само
   доверените източници** от [`sources.json`](sources.json): последния release на
   `nonbili/NouTube` и клона `main`.
2. Всеки източник се компилира с нашите оптимизации ([`scripts/patches.mjs`](scripts/patches.mjs)).
   Ако някоя кръпка вече не пасва, тя се пропуска и build-ът не се чупи.
3. Тестове:
   - **smoke** ([`scripts/smoke-test.mjs`](scripts/smoke-test.mjs)) е задължителен и работи офлайн:
     скриптът стартира без грешки, `window.NouTube` е наличен, а подаден player response с
     `adPlacements`/`adSlots`/`playerAds` излиза без реклами и с непокътнат клип;
     `ResizeObserver` е заместен в jsdom, който няма реално изчисляване на оформлението.
   - **live** ([`scripts/live-test.mjs`](scripts/live-test.mjs)) е информативен: сравнителен тест
     в m.youtube.com с Chrome на поне два клипа с реални контролни реклами. YouTube обикновено
     не показва реклами на сървърите на GitHub, затова там резултатът е „inconclusive“.
     „fail“ спира кандидата, „inconclusive“ не го спира.
4. Сравняват се новите кандидати и вече публикуваният build, който също се тества
   повторно. Предпочита се live „pass“, а иначе по-новият build. Ако най-добрият е
   публикуваният, не се публикува нищо.
5. Новият build се подписва с ECDSA P-256 ключа от secret `NOUTUBE_SIGNING_KEY` и се
   публикува като GitHub Release (`noutube-main.js` + `noutube-manifest.json`).

Приложението в колата проверява за обновяване 90 секунди след старт и после на всеки
6 часа, независимо от режима. Проверката работи на фонова нишка с най-нисък приоритет
(около 130 KB) и не пипа възпроизвеждането. Приложението приема файла, само ако подписът и
SHA-256 съвпадат и версията е по-нова.

Изтеглената версия се включва чак при следващото зареждане на NouTube като „пробна“. Ако NouTube не тръгне
до 10 секунди или не потвърди, че работи, в 3 поредни зареждания, версията се маркира като
лоша. Тогава се връща предишната версия или тази от APK-то.

Настройки → Видео показва текущия режим (uAssets, ръчен или автоматичен преход към NouTube с
причината), дали филтрите са от GitHub или вградени в APK, коя сборка на NouTube се ползва
(„на проба“ или изтеглена и чакаща) и часа на последната успешна проверка на всеки от тях.

GitHub изключва планираните workflow-и след 60 дни без активност в хранилището, а самите
планирани пускания не се броят за активност. Затова job `keepalive` в `update-filters.yml`
проверява на всеки 6 часа датата на последния commit в `main`. Ако е отпреди 30 дни или повече,
обновява файла `.github/keepalive` с текущия час. Този commit е реална активност и нулира
брояча. Освен това keepalive в двата workflow-а ги включва отново през API. Ръчен тест:
**Actions → Update YouTube filters → Run workflow** с отметка „keepalive_commit“.

## Еднократна настройка (направена: secret-ът е добавен, workflow-ът публикува release)

1. В GitHub създай **публично** хранилище `regvdl/ford-noutube-updates`, без README.
   То трябва да е публично, за да може колата да тегли без парола и Actions да са безплатни.
2. Качи съдържанието на тази папка, **без** `node_modules`, `work` и `out`. Важно е да
   влезе и скритата папка `.github`. Можеш да ползваш бутона „uploading an existing file“
   или `git push`.
3. **Settings → Secrets and variables → Actions → New repository secret**:
   - Name: `NOUTUBE_SIGNING_KEY`
   - Secret: цялото съдържание на файла
     `C:\Users\regvdl\.ford-noutube-signing\noutube-signing-private.pem`, заедно с редовете
     `-----BEGIN/END PRIVATE KEY-----`.
4. **Settings → Actions → General → Workflow permissions**: избери „Read and write permissions“.
5. **Actions → Update NouTube → Run workflow**. Първото изпълнение публикува release. От
   тук нататък всичко става автоматично.

Частният ключ **не се качва никъде другаде** и не се commit-ва. Пази копие от него. Ако
го изгубиш, трябва нов ключ и нов APK, защото публичният ключ е вграден в приложението
(`NOUTUBE_UPDATE_PUBLIC_KEY` в `app/build.gradle`) и в [`public-key.txt`](public-key.txt).

## Локално изпълнение

```powershell
npm ci
node scripts/update.mjs --dry-run      # build + тестове, без подписване
node scripts/update.mjs --dry-run --skip-live  # само компилация, без теста в YouTube
```

`--force` публикува отново, дори ако текущият build е най-добрият, но не заобикаля тестовете.
`--skip-live` не позволява публикуване. GitHub CLI е инсталиран; за достъп от този
компютър първо се изпълнява `gh auth login --hostname github.com --web`.

## Добавяне на източник

Добави запис в `sources.json` (`kind`: `latest-release` или `branch` + `ref`) **само след
като си прегледал хранилището**. Всеки код от тези източници се изпълнява в YouTube
страницата в колата.

## Лиценз

NouTube е под GNU AGPL v3. Всеки release съдържа връзка към точния изходен код, от който е
компилиран.

## Основен режим: филтри от uBlock Origin uAssets

От версия 0.8.0 приложението блокира рекламите с правила от uAssets, а NouTube е само
**резервен режим** (Настройки → Видео → „Резервен режим NouTube“ или автоматично, ако
WebView няма DOCUMENT_START_SCRIPT). Обновяването на NouTube по-горе продължава и в основния
режим, за да е готова актуална сборка, ако се наложи преход.

Workflow [`update-filters.yml`](.github/workflows/update-filters.yml) се изпълнява на всеки
6 часа:

1. [`scripts/compile-uassets.mjs`](scripts/compile-uassets.mjs) `--latest out` превръща
   правилата за m.youtube.com в данни (схема 2): `prune`, `fetchPrune`, `setUndefined`.
   Непознати форми или изключения за YouTube спират процеса.
2. [`scripts/rules.test.mjs`](scripts/rules.test.mjs) ги прилага с двигателя на приложението
   (`engine/ford-youtube-document-start.js`, копие на файла от `app/src/main/assets`).
3. [`scripts/publish-rules.mjs`](scripts/publish-rules.mjs) записва `rules/ford-youtube-rules.json`
   само при реална промяна на филтрирането.

Приложението (`FordYoutubeRules.java`) тегли `YOUTUBE_RULES_URL` във фонов режим на всеки
6 часа, проверява и строи наново данните и приема само правила, по-нови от тези в APK.

При промяна на двигателя в приложението качи и копието в `engine/`. Пакетът в APK се
възпроизвежда с:

```powershell
node .\tools\noutube-updates\scripts\compile-uassets.mjs --latest .\app\src\main\assets
```

Лицензът на правилата е GPL-3.0 и се включва в APK. Компилаторът не включва произволни
скриптове, условни Firefox правила или целия uBlock.
