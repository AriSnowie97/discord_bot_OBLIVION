# Discord-бот OBLIVION (3 в 1) + плагін OblivionLink (Velocity)

Єдина система для Minecraft-мережі **OBLIVION** (Velocity + Purpur `HUB` / `VOID` / `ORIGIN`), що замінює три сторонні боти:

1. **Модуль 1 — Чистка повідомлень і антиспам** (заміна Carl-bot): `/purge` з фільтрами, захист від флуду, дублікатів, масових згадувань, сторонніх інвайтів, фішингу (`discord-phishing-links` + `Andre601/anti-scam-database`), чорний/білий список посилань, власний список заборонених слів UA/RU + вбудований Discord AutoMod, ескалація таймаутів, `/mute`, `/unmute`. Канали DiscordSRV бот не чіпає взагалі.
2. **Модуль 2 — Тікети** (заміна TicketBot): `/ticket panel`, створення приватного каналу `тікет-0042-нік` (ліміт 1 на гравця, автовивід MC-ніка та UUID при прив'язці), закриття з підтвердженням і видаленням через N секунд, `/ticket add`.
3. **Модуль 3 — Прив'язка, ролі, ніки та статус «в грі»** (свій плагін `OblivionLink` на Velocity): `/link` у ДС + `/link КОД` у грі, синхронізація груп LuckPerms → ролі Discord (з підтримкою тимчасових груп і відкотом ручних змін), синхронізація ніків, роль «Грає на OBLIVION» + роль поточного сервера (`HUB` / `VOID` / `ORIGIN`), статус бота «Грає: N гравців на OBLIVION», `/profile`, `/online`, `/sync`.

---

## Архітектура

```text
discord_bot_OBLIVION/
├── bot/                 # Discord-бот (Node.js 20+, TypeScript, discord.js v14)
│   ├── config.yml       # Усі налаштування (перечитуються через /config reload)
│   ├── locales/uk.json  # Усі тексти бота українською мовою
│   ├── .env.example     # Шаблон секретів (токен і PostgreSQL)
│   └── src/             # Вихідний код TypeScript
├── plugin/              # Плагін OblivionLink для Velocity (Java 21, Maven, LuckPerms API)
│   └── src/main/        # Код плагіна та config.yml
└── database/
    ├── schema.sql       # Схема PostgreSQL (також створюється автоматично при старті)
    └── backup.sh        # Скрипт щоденного резервного копіювання БД
```

Плагін і бот **не відкривають додаткових портів** — обидва підключаються до однієї бази PostgreSQL та обмінюються подіями в реальному часі через `LISTEN` / `NOTIFY` (`oblivion_mc_to_bot` та `oblivion_bot_to_mc`). Після перезапуску бот автоматично дочитує пропущені події з таблиці `sync_events` та виконує повну пересинхронізацію.

---

## 1. Підготовка PostgreSQL

На тому ж сервері PostgreSQL, де працює LuckPerms, створіть **окрему базу даних і користувача**:

```sql
CREATE USER oblivion_bot WITH PASSWORD 'НАДІЙНИЙ_ПАРОЛЬ';
CREATE DATABASE oblivion_bot OWNER oblivion_bot;
GRANT ALL PRIVILEGES ON DATABASE oblivion_bot TO oblivion_bot;
```

Таблиці з [`database/schema.sql`](database/schema.sql) бот і плагін створюють автоматично при першому запуску (за бажанням можна також виконати `psql -U oblivion_bot -d oblivion_bot -f database/schema.sql`).

---

## 2. Налаштування Discord Developer Portal та прав бота

1. Відкрийте додаток бота (Application ID: `1507533002991734814`) у [Discord Developer Portal](https://discord.com/developers/applications).
2. У вкладці **Bot → Privileged Gateway Intents** увімкніть:
   - **Server Members Intent** (потрібно для синхронізації ролей, ніків і відкоту ручних змін)
   - **Message Content Intent** (потрібно для антиспаму та `/purge contains`)
3. Запросіть бота на сервер **без права Administrator**, обравши scope `bot` + `applications.commands` і такі права:
   - `View Channels`, `Send Messages`, `Embed Links`, `Read Message History`
   - `Manage Roles` (роль бота у налаштуваннях сервера має стояти **вище** за всі синхронізовані ролі!)
   - `Manage Nicknames`
   - `Manage Channels` (для створення/видалення тікетів)
   - `Manage Messages` (для `/purge` та антиспаму)
   - `Moderate Members` (для таймаутів `/mute`, `/unmute` та антиспаму)
   - `Manage Guild` (для перевірки власних інвайтів сервера та синхронізації Discord AutoMod)

---

## 3. Встановлення та запуск Discord-бота (Pterodactyl)

### Локальна збірка (або збірка прямо на сервері)

Потрібен **Node.js 20+**:

```bash
cd bot
npm install
npm run build
```

Для запуску тестів:

```bash
npm test
```

### Запуск у Pterodactyl (Node.js generic)

1. У панелі Pterodactyl імпортуйте egg **Node.js generic** із [офіційної бібліотеки eggs](https://eggs.pterodactyl.io/) (якщо його ще немає) і створіть сервер **«OBLIVION Bot»** (512 МБ – 1 ГБ RAM, окремий порт не потрібен).
2. Завантажте вміст папки `bot/` (зокрема `dist/`, `package.json`, `package-lock.json`, `config.yml`, `locales/uk.json`) через файловий менеджер або SFTP.
3. У папці сервера створіть файл `.env` на основі `bot/.env.example` (або задайте змінні в Startup Variables панелі):
   ```env
   DISCORD_TOKEN=ваш_токен_бота
   DISCORD_CLIENT_ID=1507533002991734814
   DISCORD_GUILD_ID=id_вашого_discord_сервера
   PGHOST=внутрішній_ip_вузла_postgres
   PGPORT=5432
   PGDATABASE=oblivion_bot
   PGUSER=oblivion_bot
   PGPASSWORD=НАДІЙНИЙ_ПАРОЛЬ
   PGSSL=false
   ```
4. Заповніть ID ролей, категорії тікетів, лог-каналів, каналів DiscordSRV та назви привілеїв у `bot/config.yml`.
5. Команда запуску в Pterodactyl:
   - якщо завантажено без `node_modules`: `npm ci --omit=dev && node dist/index.js`
   - якщо `node_modules` уже встановлено: `node dist/index.js`
6. Увімкніть автоперезапуск при падінні в Pterodactyl.

---

## 4. Збірка та встановлення плагіна OblivionLink (Velocity)

Потрібна **Java 21** та **Maven 3.9+**:

```bash
cd plugin
mvn clean package
```

Зібраний JAR-файл з усіма залежностями буде за шляхом:
`plugin/target/OblivionLink-1.0.0.jar`

### Встановлення на Velocity

1. Скопіюйте `OblivionLink-1.0.0.jar` у папку `plugins/` вашого проксі-сервера Velocity (поруч із LuckPerms для Velocity).
2. Перезапустіть Velocity — плагін створить `plugins/oblivionlink/config.yml`.
3. Вкажіть у `plugins/oblivionlink/config.yml` параметри підключення до тієї самої БД `oblivion_bot`:
   ```yaml
   database:
     host: "127.0.0.1"
     port: 5432
     name: "oblivion_bot"
     user: "oblivion_bot"
     password: "НАДІЙНИЙ_ПАРОЛЬ"
   ```
4. Перезапустіть Velocity. Команди `/link <код>` та `/unlink` працюватимуть на всіх серверах мережі (`HUB`, `VOID`, `ORIGIN`).

---

## 5. Сумісність із DiscordSRV

DiscordSRV залишається **тільки для мосту чату та лічильника онлайну в темі каналу**. У конфігах DiscordSRV вимкніть:

- `synchronization.yml`:
  - `GroupRoleSynchronizationGroupsAndRolesToSync`: залиште порожнім `{}`
  - `NicknameSynchronizationEnabled: false`
- `linking.yml`:
  - `MinecraftDiscordAccountLinkedRoleNameToAddUserTo: ""`
  - `RequireLinkedAccountToPlay.Enabled: false`
- У `bot/config.yml` додайте ID усіх чат-каналів DiscordSRV (наприклад, `#oblivion-origin`) у `discordSrvChannels` — бот повністю ігноруватиме їх для антиспаму й `/purge`.

---

## 6. Щоденне резервне копіювання БД

Скрипт [`database/backup.sh`](database/backup.sh) створює стиснутий дамп `.sql.gz` і зберігає копії за останні 14 днів:

```bash
chmod +x database/backup.sh
# Додайте у crontab (щодня о 04:00):
0 4 * * * /шлях/до/проєкту/database/backup.sh >> /var/log/oblivion-backup.log 2>&1
```

Також увімкніть щоденні бекапи контейнера бота в розділі **Schedules** панелі Pterodactyl.

---

## 7. Список команд

### Гравець (у Discord)
| Команда | Опис |
| --- | --- |
| `/link` | Отримати одноразовий 6-значний код прив'язки (діє 5 хвилин) |
| `/unlink` | Зняти прив'язку Discord ↔ Minecraft |
| `/profile [@user]` | Переглянути нік, UUID, привілей, поточний сервер і дату прив'язки |
| `/online` | Кількість гравців на кожному сервері мережі (`HUB`, `VOID`, `ORIGIN`) |

### Гравець (у Minecraft на будь-якому сервері Velocity)
| Команда | Опис |
| --- | --- |
| `/link <код>` | Підтвердити прив'язку кодом із Discord |
| `/unlink` | Зняти прив'язку Minecraft ↔ Discord |

### Стафф (у Discord — `permissions.staffRoles` / `adminRoles`)
| Команда | Опис |
| --- | --- |
| `/purge <amount> [user] [bots] [contains] [links] [attachments]` | Видалити до 100 повідомлень (не старших за 14 днів; заблоковано в каналах DiscordSRV) |
| `/mute <@user> <duration> [reason]` | Видати таймаут (`10m`, `1h`, `1d`, `30хв`, до 28 днів) |
| `/unmute <@user> [reason]` | Зняти активний таймаут |
| `/ticket add <@user>` | Додати учасника до поточного відкритого тікету |
| `/sync [@user]` | Примусова синхронізація гравця (або всіх гравців, якщо `@user` не вказано) |

### Адміністратор (у Discord — `permissions.adminRoles`)
| Команда | Опис |
| --- | --- |
| `/ticket panel [#channel]` | Опублікувати ембед із кнопкою «Створити тікет» |
| `/link-admin force <@user> <nick> [overwrite]` | Примусово прив'язати Discord-учасника до Minecraft-ніка (працює й для офлайн-гравців через LuckPerms) |
| `/link-admin remove [user] [nick]` | Видалити прив'язку за Discord-учасником або Minecraft-ніком |
| `/config reload` | Перечитати `config.yml` і `locales/uk.json` без перезапуску бота |
| `/config status` | Діагностика: стан БД, плагіна Velocity, фішинг-бази, онлайну й аптайму |

> **Примітка щодо `/link-admin`**: Discord API забороняє одночасно викликати slash-команду без підкоманд (`/link`) і мати підкоманди під тим самим ім'ям (`/link force`). Тому для зручності гравців залишено коротку команду `/link`, а адміністративні дії винесено в `/link-admin force` та `/link-admin remove` (вони також показуються в автодоповненні, коли ви вводите `/link`).
