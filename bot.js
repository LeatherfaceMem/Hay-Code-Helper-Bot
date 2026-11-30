// ============================================================
//  Հայ Կոդ – Telegram Group Bot
// ============================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Telegraf } = require('telegraf');
const Database = require('better-sqlite3');

// ---------- Բազայի ինիցիալիզացիա ----------
const db = new Database(path.join(__dirname, 'bot.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id       INTEGER PRIMARY KEY,
    username      TEXT,
    first_name    TEXT,
    last_name     TEXT,
    join_date     INTEGER,
    message_count INTEGER DEFAULT 0,
    warn_count    INTEGER DEFAULT 0,
    is_muted      INTEGER DEFAULT 0,
    is_banned     INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS messages (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   INTEGER,
    chat_id   INTEGER,
    timestamp INTEGER
  );
  CREATE TABLE IF NOT EXISTS warnings (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   INTEGER,
    admin_id  INTEGER,
    reason    TEXT,
    timestamp INTEGER
  );
`);

// ---------- Կոնֆիգուրացիա ----------
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_IDS = (process.env.ADMIN_IDS || '')
  .split(',')
  .map(id => parseInt(id.trim(), 10))
  .filter(n => !isNaN(n));

const GROUP_NAME = process.env.GROUP_NAME || 'Հայ Կոդ';
const ABOUT_SECTION = process.env.ABOUT_SECTION || 'About Members';

const rulesPath = path.join(__dirname, 'rules.txt');
const GROUP_RULES = fs.existsSync(rulesPath)
  ? fs.readFileSync(rulesPath, 'utf-8').trim()
  : 'Կանոնները սահմանված չեն։';

// ---------- Օժանդակ ֆունկցիաներ ----------

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getUserInfo(userId) {
  return db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
}

function findUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(username);
}

function getUserWarnings(userId, limit = 5) {
  return db.prepare(`
    SELECT * FROM warnings
    WHERE user_id = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(userId, limit);
}

function getActivityLevel(userId) {
  const threeDaysAgo = Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60;
  const count = db.prepare(`
    SELECT COUNT(*) AS cnt FROM messages
    WHERE user_id = ? AND timestamp >= ?
  `).get(userId, threeDaysAgo).cnt;

  if (count === 0) return 0;
  if (count <= 5) return 1;
  if (count <= 10) return 2;
  if (count <= 20) return 3;
  if (count <= 30) return 4;
  if (count <= 50) return 5;
  if (count <= 70) return 6;
  if (count <= 100) return 7;
  if (count <= 150) return 8;
  if (count <= 200) return 9;
  return 10;
}

function formatDate(timestamp) {
  return new Date(timestamp * 1000).toLocaleString('hy-AM');
}

// ---------- Թիրախի (target) որոշում ----------
// Առաջնահերթություն:
//   1. @username փաստարկով → DB-ից
//   2. Թվային ID փաստարկով → DB-ից կամ ուղիղ
//   3. Reply-ով պատասխանված օգտատեր
//   4. null
function parseTarget(ctx) {
  const args = (ctx.message.text || '').split(/\s+/).slice(1);
  const replyFrom = ctx.message.reply_to_message?.from;

  // 1. @username
  if (args.length > 0 && args[0].startsWith('@')) {
    const uname = args[0].slice(1);
    const dbUser = findUserByUsername(uname);
    if (dbUser) {
      return {
        target: {
          id: dbUser.user_id,
          username: dbUser.username,
          first_name: dbUser.first_name,
          last_name: dbUser.last_name,
        },
        restArgs: args.slice(1),
        source: 'username',
      };
    }
    // Չգտնվեց DB-ում — փորձենք reply-ով, եթե կա
    if (replyFrom) {
      return {
        target: {
          id: replyFrom.id,
          username: replyFrom.username,
          first_name: replyFrom.first_name,
          last_name: replyFrom.last_name,
        },
        restArgs: args,
        source: 'reply-fallback',
      };
    }
    return {
      target: null,
      error:
        `❌ @${uname}-ը չի գտնվել բազայում։\n\n` +
        `👉 Խնդրեք նրան գրել խմբում գոնե մեկ հաղորդագրություն, որպեսզի բոտը ճանաչի նրան, ` +
        `կամ օգտագործեք նրա ID-ն (օր.՝ \`/ban 123456789\`)։`,
      restArgs: args.slice(1),
      source: 'username-miss',
    };
  }

  // 2. Թվային ID
  if (args.length > 0 && /^-?\d+$/.test(args[0])) {
    const id = parseInt(args[0], 10);
    const dbUser = getUserInfo(id);
    return {
      target: {
        id,
        username: dbUser?.username,
        first_name: dbUser?.first_name || `ID ${id}`,
        last_name: dbUser?.last_name,
      },
      restArgs: args.slice(1),
      source: 'id',
    };
  }

  // 3. Reply
  if (replyFrom) {
    return {
      target: {
        id: replyFrom.id,
        username: replyFrom.username,
        first_name: replyFrom.first_name,
        last_name: replyFrom.last_name,
      },
      restArgs: args,
      source: 'reply',
    };
  }

  // 4. Ոչինչ
  return { target: null, restArgs: args, source: 'none' };
}

// ---------- Բոտի instance ----------
if (!BOT_TOKEN) {
  console.error('❌ BOT_TOKEN-ը .env-ում բացակայում է։');
  process.exit(1);
}
const bot = new Telegraf(BOT_TOKEN);

// ---------- Միջնորդ ծրագրեր ----------

bot.use((ctx, next) => {
  if (ctx.chat && (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup')) {
    return next();
  }
});

bot.on('message', async (ctx, next) => {
  if (ctx.from && !ctx.from.is_bot) {
    const userId = ctx.from.id;
    const chatId = ctx.chat.id;
    const now = Math.floor(Date.now() / 1000);

    const user = getUserInfo(userId);
    if (!user) {
      db.prepare(`
        INSERT INTO users (user_id, username, first_name, last_name, join_date)
        VALUES (?, ?, ?, ?, ?)
      `).run(userId, ctx.from.username, ctx.from.first_name, ctx.from.last_name, now);
    } else {
      db.prepare(`
        UPDATE users SET username = ?, first_name = ?, last_name = ?
        WHERE user_id = ?
      `).run(ctx.from.username, ctx.from.first_name, ctx.from.last_name, userId);
    }

    db.prepare('UPDATE users SET message_count = message_count + 1 WHERE user_id = ?')
      .run(userId);
    db.prepare('INSERT INTO messages (user_id, chat_id, timestamp) VALUES (?, ?, ?)')
      .run(userId, chatId, now);
  }
  return next();
});

// ---------- Նոր անդամների գրանցում և ողջույն ----------
bot.on('new_chat_members', async (ctx) => {
  const now = Math.floor(Date.now() / 1000);

  for (const member of ctx.message.new_chat_members) {
    if (member.is_bot) continue;

    db.prepare(`
      INSERT OR IGNORE INTO users (user_id, username, first_name, last_name, join_date)
      VALUES (?, ?, ?, ?, ?)
    `).run(member.id, member.username, member.first_name, member.last_name, now);

    const displayName = member.first_name || member.username || 'ընկեր';
    const mention = `<a href="tg://user?id=${member.id}">${escapeHtml(displayName)}</a>`;

    const welcomeText =
      `${mention}, Բարի գալուստ <b>${escapeHtml(GROUP_NAME)}</b> 👋\n\n` +
      `Խնդրում ենք ծանոթանալ մյուսների հետ և լրացնել Ձեր մասին ինֆորմացիան ` +
      `<b>${escapeHtml(ABOUT_SECTION)}</b> բաժնում՝ ըստ հատուկ պահանջների։`;

    try {
      await ctx.reply(welcomeText, {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true },
      });
    } catch (e) {
      console.error('Ողջույնը չուղարկվեց:', e.message);
      try {
        await ctx.reply(
          `Բարի գալուստ ${GROUP_NAME} 👋 Խնդրում ենք լրացնել Ձեր ինֆորմացիան ${ABOUT_SECTION} բաժնում։`
        );
      } catch (e2) {
        console.error('Fallback ողջույնը նույնպես ձախողվեց:', e2.message);
      }
    }
  }
});

// ---------- Հրամաններ բոլորի համար ----------

// /info – սեփական, @username-ով կամ reply-ով
bot.command('info', async (ctx) => {
  const args = (ctx.message.text || '').split(/\s+/).slice(1);
  const replyFrom = ctx.message.reply_to_message?.from;
  let target;

  if (args.length > 0 && args[0].startsWith('@')) {
    const uname = args[0].slice(1);
    const dbUser = findUserByUsername(uname);
    if (!dbUser) return ctx.reply(`❌ @${uname}-ը չի գտնվել բազայում։`);
    target = {
      id: dbUser.user_id,
      username: dbUser.username,
      first_name: dbUser.first_name,
      last_name: dbUser.last_name,
    };
  } else if (args.length > 0 && /^-?\d+$/.test(args[0])) {
    const id = parseInt(args[0], 10);
    const dbUser = getUserInfo(id);
    if (!dbUser) return ctx.reply(`❌ ID ${id}-ը չի գտնվել բազայում։`);
    target = {
      id: dbUser.user_id,
      username: dbUser.username,
      first_name: dbUser.first_name,
      last_name: dbUser.last_name,
    };
  } else if (replyFrom) {
    target = {
      id: replyFrom.id,
      username: replyFrom.username,
      first_name: replyFrom.first_name,
      last_name: replyFrom.last_name,
    };
  } else {
    // Սեփական տեղեկություն
    target = {
      id: ctx.from.id,
      username: ctx.from.username,
      first_name: ctx.from.first_name,
      last_name: ctx.from.last_name,
    };
  }

  const userInfo = getUserInfo(target.id);
  if (!userInfo) return ctx.reply('Օգտատերը բազայում չի գտնվել։');

  const activity = getActivityLevel(target.id);
  const joinDate = userInfo.join_date ? formatDate(userInfo.join_date) : 'Անհայտ';

  const warnings = getUserWarnings(target.id, 5);
  let warnSection = `⚠️ Զգուշացումներ: ${userInfo.warn_count}`;
  if (userInfo.warn_count > 0 && warnings.length > 0) {
    warnSection += '\n';
    for (const w of warnings) {
      const admin = getUserInfo(w.admin_id);
      const adminName = admin
        ? (admin.first_name || admin.username || 'Ադմին')
        : `ID ${w.admin_id}`;
      warnSection += `   • ${formatDate(w.timestamp)} — ${escapeHtml(w.reason)} (ադմին: ${escapeHtml(adminName)})\n`;
    }
    if (userInfo.warn_count > 5) {
      warnSection += `   • ... և ևս ${userInfo.warn_count - 5} զգուշացում\n`;
    }
  }

  const message =
    `👤 <b>Օգտատիրոջ տեղեկություն</b>\n` +
    `Անուն: ${escapeHtml(userInfo.first_name || '')} ${escapeHtml(userInfo.last_name || '')}\n` +
    `Username: ${userInfo.username ? '@' + escapeHtml(userInfo.username) : 'չկա'}\n` +
    `🆔 ID: <code>${userInfo.user_id}</code>\n` +
    `📅 Միացման օր: ${escapeHtml(joinDate)}\n` +
    `💬 Նամակների քանակ: ${userInfo.message_count}\n` +
    `📊 Ակտիվություն (վերջին 3 օր): ${activity}/10\n` +
    warnSection.trimEnd();

  ctx.replyWithHTML(message);
});

// /rules
bot.command('rules', (ctx) => {
  ctx.reply(`📜 *Խմբի կանոններ*\n\n${GROUP_RULES}`, { parse_mode: 'Markdown' });
});

// /admins
bot.command('admins', async (ctx) => {
  let list = '👑 *Ադմիններ:*\n';
  for (const adminId of ADMIN_IDS) {
    try {
      const member = await ctx.telegram.getChatMember(ctx.chat.id, adminId);
      const u = member.user;
      list += `- ${u.first_name || ''} ${u.last_name || ''} (@${u.username || 'չկա'})\n`;
    } catch {
      list += `- Անհայտ ադմին (ID: ${adminId})\n`;
    }
  }
  ctx.replyWithMarkdown(list);
});

// /report
bot.command('report', async (ctx) => {
  const replyFrom = ctx.message.reply_to_message?.from;
  if (!replyFrom) {
    return ctx.reply(
      'Խնդրում եմ պատասխանել (reply) այն օգտատիրոջ հաղորդագրությանը, ում ցանկանում եք բողոքարկել։'
    );
  }

  const reported = replyFrom;
  const reporter = ctx.from;
  const reason = ctx.message.text.split(/\s+/).slice(1).join(' ') || 'Պատճառը նշված չէ';

  const reportMsg =
    `🚨 *Բողոք*\n` +
    `Ուղարկող: ${reporter.first_name} (@${reporter.username || 'չկա'}) [ID: ${reporter.id}]\n` +
    `Բողոքարկված: ${reported.first_name} (@${reported.username || 'չկա'}) [ID: ${reported.id}]\n` +
    `Պատճառ: ${reason}`;

  let sentCount = 0;
  for (const adminId of ADMIN_IDS) {
    try {
      await ctx.telegram.sendMessage(adminId, reportMsg, { parse_mode: 'Markdown' });
      sentCount++;
    } catch (e) {
      console.error(`Չհաջողվեց ուղարկել ադմին ${adminId}-ին:`, e.message);
    }
  }

  ctx.reply(`Բողոքն ուղարկված է ադմիններին (${sentCount}/${ADMIN_IDS.length})։`);
});

// ---------- Ադմինի միջնորդ ծրագիր ----------
function isAdmin(ctx, next) {
  if (ADMIN_IDS.includes(ctx.from.id)) return next();
  return ctx.reply('⛔ Դուք լիազորված չեք այս հրամանի համար։');
}

// ---------- Ադմին հրամաններ ----------

// /warn @user [պատճառ]
bot.command('warn', isAdmin, async (ctx) => {
  const { target, restArgs, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply('Օգտագործում՝\n`/warn @user [պատճառ]`\nկամ reply արեք հաղորդագրությանը', { parse_mode: 'Markdown' });
  }

  const reason = restArgs.join(' ') || 'Պատճառը նշված չէ';
  const now = Math.floor(Date.now() / 1000);

  let user = getUserInfo(target.id);
  if (!user) {
    db.prepare(`
      INSERT INTO users (user_id, username, first_name, last_name, join_date)
      VALUES (?, ?, ?, ?, ?)
    `).run(target.id, target.username, target.first_name, target.last_name, now);
    user = getUserInfo(target.id);
  }

  db.prepare('INSERT INTO warnings (user_id, admin_id, reason, timestamp) VALUES (?, ?, ?, ?)')
    .run(target.id, ctx.from.id, reason, now);

  const newCount = user.warn_count + 1;
  db.prepare('UPDATE users SET warn_count = ? WHERE user_id = ?').run(newCount, target.id);

  let msg =
    `⚠️ ${escapeHtml(target.first_name || 'Օգտատեր')}-ը ստացել է զգուշացում։\n` +
    `📝 Պատճառ: ${escapeHtml(reason)}\n` +
    `📊 Ընդհանուր զգուշացումներ՝ ${newCount}`;

  if (newCount >= 3) {
    try {
      await ctx.telegram.banChatMember(ctx.chat.id, target.id);
      db.prepare('UPDATE users SET is_banned = 1 WHERE user_id = ?').run(target.id);
      msg += `\n🚫 Օգտատերը արգելափակվել է 3 զգուշացումից հետո։`;
    } catch (e) {
      console.error('Ban-ը ձախողվեց:', e.message);
    }
  }
  ctx.replyWithHTML(msg);
});

// /mute @user [րոպեներ]
bot.command('mute', isAdmin, async (ctx) => {
  const { target, restArgs, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/mute @user [րոպեներ]`\n`/mute @user 30` — 30 րոպեով\n`/mute @user` — անժամկետ\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  // Parse duration
  let minutes = null;
  if (restArgs.length > 0) {
    const m = restArgs[0].match(/^(\d+)$/);
    if (m) minutes = parseInt(m[1], 10);
  }

  const permissions = {
    can_send_messages: false,
    can_send_audios: false,
    can_send_documents: false,
    can_send_photos: false,
    can_send_videos: false,
    can_send_video_notes: false,
    can_send_voice_notes: false,
    can_send_polls: false,
    can_send_other_messages: false,
    can_add_web_page_previews: false,
  };

  const request = {
    chat_id: ctx.chat.id,
    user_id: target.id,
    permissions,
  };

  if (minutes && minutes > 0) {
    request.until_date = Math.floor(Date.now() / 1000) + minutes * 60;
  }

  try {
    await ctx.telegram.callApi('restrictChatMember', request);
    db.prepare('UPDATE users SET is_muted = 1 WHERE user_id = ?').run(target.id);

    const durationText = minutes ? `${minutes} րոպեով` : 'անժամկետ';
    ctx.reply(`🔇 ${escapeHtml(target.first_name || 'Օգտատեր')}-ը խլացվել է (${durationText})։`);
  } catch (e) {
    ctx.reply('Չհաջողվեց խլացնել՝ ' + e.message);
  }
});

// /unmute @user
bot.command('unmute', isAdmin, async (ctx) => {
  const { target, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/unmute @user`\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  try {
    await ctx.telegram.callApi('restrictChatMember', {
      chat_id: ctx.chat.id,
      user_id: target.id,
      permissions: {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_video_notes: true,
        can_send_voice_notes: true,
        can_send_polls: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true,
      },
    });
    db.prepare('UPDATE users SET is_muted = 0 WHERE user_id = ?').run(target.id);
    ctx.reply(`🔊 ${escapeHtml(target.first_name || 'Օգտատեր')}-ը վերականգնվել է։`);
  } catch (e) {
    ctx.reply('Չհաջողվեց վերականգնել՝ ' + e.message);
  }
});

// /ban @user
bot.command('ban', isAdmin, async (ctx) => {
  const { target, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/ban @user`\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  try {
    await ctx.telegram.banChatMember(ctx.chat.id, target.id);
    db.prepare('UPDATE users SET is_banned = 1 WHERE user_id = ?').run(target.id);
    ctx.reply(`🚫 ${escapeHtml(target.first_name || 'Օգտատեր')}-ը արգելափակվել է։`);
  } catch (e) {
    ctx.reply('Չհաջողվեց արգելափակել՝ ' + e.message);
  }
});

// /unban @user
bot.command('unban', isAdmin, async (ctx) => {
  const { target, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/unban @user`\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  try {
    await ctx.telegram.unbanChatMember(ctx.chat.id, target.id);
    db.prepare('UPDATE users SET is_banned = 0 WHERE user_id = ?').run(target.id);
    ctx.reply(`✅ ${escapeHtml(target.first_name || 'Օգտատեր')}-ի արգելափակումը վերացվել է։`);
  } catch (e) {
    ctx.reply('Չհաջողվեց վերացնել՝ ' + e.message);
  }
});

// /kick @user
bot.command('kick', isAdmin, async (ctx) => {
  const { target, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/kick @user`\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  try {
    await ctx.telegram.banChatMember(ctx.chat.id, target.id);
    await ctx.telegram.unbanChatMember(ctx.chat.id, target.id);
    ctx.reply(`👢 ${escapeHtml(target.first_name || 'Օգտատեր')}-ը դուրս է հանվել խմբից։`);
  } catch (e) {
    ctx.reply('Չհաջողվեց դուրս հանել՝ ' + e.message);
  }
});

// /clearwarns @user
bot.command('clearwarns', isAdmin, async (ctx) => {
  const { target, error } = parseTarget(ctx);
  if (error) return ctx.reply(error);
  if (!target) {
    return ctx.reply(
      'Օգտագործում՝\n`/clearwarns @user`\nկամ reply արեք հաղորդագրությանը',
      { parse_mode: 'Markdown' }
    );
  }

  db.prepare('DELETE FROM warnings WHERE user_id = ?').run(target.id);
  db.prepare('UPDATE users SET warn_count = 0 WHERE user_id = ?').run(target.id);
  ctx.reply(`🧹 ${escapeHtml(target.first_name || 'Օգտատեր')}-ի բոլոր զգուշացումները մաքրվել են։`);
});

// ---------- Սխալների գլոբալ մշակում ----------
bot.catch((err, ctx) => {
  console.error('❌ Բոտի runtime սխալ:', err.message || err);
  if (ctx?.chat) console.error('   Չաթ:', ctx.chat.id, '| Օգտատեր:', ctx.from?.id);
  if (ctx?.update?.update_id) console.error('   Update ID:', ctx.update.update_id);
});

process.on('unhandledRejection', (reason) => {
  console.error('❌ Unhandled Rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('❌ Uncaught Exception:', err);
});

// ---------- Գործարկում ----------
(async () => {
  console.log('\n🚀 ===================================');
  console.log('   Հայ Կոդ Bot – գործարկում');
  console.log('   ===================================');
  console.log('   Node:', process.version);
  console.log('   BOT_TOKEN:', BOT_TOKEN ? '✅ առկա է' : '❌ բացակայում է');
  console.log('   ADMIN_IDS:', ADMIN_IDS.length ? `✅ ${ADMIN_IDS.join(', ')}` : '⚠️ դատարկ է');
  console.log('   GROUP_NAME:', GROUP_NAME);
  console.log('   ABOUT_SECTION:', ABOUT_SECTION);
  console.log('   GROUP_RULES:', GROUP_RULES.length, 'սիմվոլ');
  console.log('   Rules ֆայլ:', fs.existsSync(rulesPath) ? '✅ rules.txt գտնված է' : '⚠️ rules.txt չկա');

  try {
    db.prepare('SELECT 1 AS x').get();
    console.log('   SQLite: ✅ աշխատում է');
  } catch (e) {
    console.error('   SQLite: ❌', e.message);
    process.exit(1);
  }

  try {
    const me = await bot.telegram.getMe();
    console.log(`   Telegram: ✅ միացած ենք @${me.username} (ID: ${me.id})`);
  } catch (e) {
    console.error('   Telegram: ❌', e.message);
    if (e.response?.error_code === 401) {
      console.error('   👉 BOT_TOKEN-ը անվավեր է։ Վերականգնեք BotFather-ով։');
    }
    process.exit(1);
  }

  // 📋 Սահմանենք հրամանների ընտրացանկը (կհայտնվի երբ օգտատերը գրի "/")
  try {
    await bot.telegram.setMyCommands(
      [
        { command: 'info', description: 'Օգտատիրոջ տեղեկություն (սեփական կամ @username)' },
        { command: 'rules', description: 'Խմբի կանոնները' },
        { command: 'admins', description: 'Ադմինների ցանկ' },
        { command: 'report', description: 'Բողոքարկել օգտատիրոջը (reply-ով)' },
        { command: 'warn', description: '⚠️ Զգուշացում՝ /warn @user [պատճառ]' },
        { command: 'mute', description: '🔇 Խլացնել՝ /mute @user [րոպեներ]' },
        { command: 'unmute', description: '🔊 Վերականգնել՝ /unmute @user' },
        { command: 'ban', description: '🚫 Արգելափակել՝ /ban @user' },
        { command: 'unban', description: '✅ Վերացնել ban-ը՝ /unban @user' },
        { command: 'kick', description: '👢 Դուրս հանել՝ /kick @user' },
        { command: 'clearwarns', description: '🧹 Մաքրել warning-ները՝ /clearwarns @user' },
      ],
      { scope: { type: 'all_group_chats' } }
    );
    console.log('   Commands menu: ✅ սահմանված է (11 հրաման)');
  } catch (e) {
    console.error('   Commands menu: ⚠️ չհաջողվեց սահմանել՝', e.message);
  }

  console.log('   ===================================\n');

  try {
    await bot.launch({ dropPendingUpdates: true });
    console.log('✅ Բոտը ակտիվ է և լսում է հաղորդագրություններին։');
    console.log('   Սեղմեք Ctrl+C՝ դադարեցնելու համար։\n');
  } catch (e) {
    console.error('❌ Գործարկման ձախողում:', e.message);
    if (e.response?.error_code === 409) {
      console.error('   👉 409 CONFLICT – այլ bot instance է աշխատում։');
      console.error('   👉 Կատարեք՝ taskkill /F /IM node.exe');
      console.error('   👉 Սպասեք 60 վայրկյան և նորից փորձեք։');
    } else if (e.response?.error_code === 401) {
      console.error('   👉 401 UNAUTHORIZED – BOT_TOKEN-ը սխալ է։ Վերականգնեք BotFather-ով։');
    }
    process.exit(1);
  }
})();

// ---------- Անջատում ----------
process.once('SIGINT', () => {
  console.log('\n🛑 Ստացվել է SIGINT – դադարեցվում է...');
  bot.stop('SIGINT');
  setTimeout(() => process.exit(0), 500);
});
process.once('SIGTERM', () => {
  console.log('\n🛑 Ստացվել է SIGTERM – դադարեցվում է...');
  bot.stop('SIGTERM');
  setTimeout(() => process.exit(0), 500);
});