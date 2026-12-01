# Live test checklist

A walk-through to check every feature in the real server. You need **your account** (Owner) and
**an alt account** that is a normal member. Takes about 20 minutes. Tick each box as you go.

Before you start:

- [ ] `pm2 ls` shows `modbot` **online**, and `pm2 logs modbot --lines 5` shows `Logged in as Outpost_Guard`.
- [ ] The alt is **not** in Test Server yet (or leave with it first).
- [ ] Keep `#logs` and `#automod-log` open in another window: most steps post a card there.

If a step fails, note the step number and copy the last lines of `pm2 logs modbot --lines 30`.

---

## 1. Joining and verification

1. [ ] Invite the alt and join. The alt sees **only `#verify` and `#rules`**.
2. [ ] `#logs` shows **📥 Member joined** with the account age and **📨 Invite** (which invite was used).
3. [ ] In `#hangout`, a welcome message mentions the alt.
4. [ ] With the alt, react ✅ on the panel in `#verify`. The reaction disappears, the alt gets **Member**,
       and the rest of the channels appear.
5. [ ] `#logs` shows **✅ Member verified**.

## 2. Automod and scam links (use the alt; staff are never automodded)

6. [ ] Post `check this out https://dlscord.com/nitro` in `#hangout`.
       It's deleted, the alt gets a **10 minute timeout**, and `#automod-log` shows **🤖 Automod: Scam link**
       ("pretends to be discord.com").
7. [ ] On that card, react ⏱️ **with your account**. Expect a short "timed out" notice. (Then end the timeout with `!untimeout @alt`.)
8. [ ] Post `free nitro` (a banned phrase). It's deleted with **Automod: Banned word**, no timeout.
9. [ ] Post a normal message, then **edit** it to `free nitro`. The edit is caught too ("edited message").
10. [ ] Post `https://discord.com` and `https://youtube.com`. They are **not** removed.

## 3. Reports

11. [ ] With the alt, **reply** to one of your messages with `!report testing reports`.
        The `!report` message vanishes at once, and the alt gets a **DM** thanking them.
12. [ ] `#automod-log` shows **🚩 Report: message** with a jump link and your message quoted.
13. [ ] Run `!report` again within a minute. The alt is told to wait.

## 4. Tickets

14. [ ] With the alt, react 📝 **Appeal** on the panel in `#tickets`. A private thread `📝 appeal-<name>` opens,
        **Admin** is pinged, and the intro asks which case.
15. [ ] React 🚨 too. No second ticket opens (the alt gets a DM with a link to the open one).
16. [ ] Write a line in the thread with the alt, then **react 🔒** on the intro **with your account**.
        The thread locks, and `#modmail` gets a **📜 transcript** `.txt` with both messages in order.

## 5. Modmail

17. [ ] DM the bot with the alt: `hello staff`. A **📬 thread** opens in `#modmail`, Moderators are pinged,
        and the alt gets a confirmation.
18. [ ] Reply in the thread with your account: the alt gets it by DM. Write `// private note`: the alt does **not** get it.
19. [ ] `!close done` in the thread. The alt is told it's closed, and a transcript lands in `#modmail`.

## 6. Cases, warnings and notes (your account, in any staff channel)

20. [ ] `!warn @alt test warning`. Reply shows **1 active warning** and a case number. Auto-deletes after 10 s.
21. [ ] `!note @alt testing notes`. Reply says the alt was **not** told.
22. [ ] `!reason <warn case #> fixed reason`, then `!case <#>`: shows **Edited** with the old reason.
23. [ ] `!history @alt` lists the warning, note and earlier automod/timeout cases. `!warnings @alt` shows the
        active count.

## 7. Mute evasion

24. [ ] `!mute @alt 10m evasion test`. The alt gets **Muted**.
25. [ ] Leave the server with the alt, rejoin, and verify again. The alt gets **Muted back** right away,
        and `#automod-log` shows **🔁 Mute evasion blocked**.
26. [ ] `!unmute @alt`.

## 8. Temporary ban and appeal

27. [ ] `!ban @alt 2m temp ban test`. The alt gets a **DM** first ("for 2m … unbanned automatically") and is banned.
28. [ ] `!tempbans` lists it with the time left.
29. [ ] With the alt, DM the bot `please unban me`. A **⚖️ Ban appeal** thread opens in `#modmail`
        showing the ban reason and case.
30. [ ] Wait for the 2 minutes. The alt is unbanned, gets a DM, and `#logs` shows **Temporary ban ended**.
        (If you run `!accept` first instead, the timer is cancelled.)
31. [ ] The appeal thread is still open: run `!deny test` in it. The alt is told; DMing again says
        "appeal again in 30 days".

## 9. Alt detection

32. [ ] Make sure the alt has left. Ban any throwaway account, or note the alt's name, then
        **change the alt's username** to something close to a banned name (e.g. add `_2`) and rejoin.
        `#automod-log` shows **🕵️ Possible ban evasion**. *(Only bans made after this update count.)*

## 10. Polls

33. [ ] `!poll 2m Test poll? | Red | Blue`. A poll appears in `#polls` with 1️⃣ 2️⃣ and a **Polls** ping.
34. [ ] Vote 1️⃣ with the alt, then 2️⃣: the 1️⃣ vote is **removed** (one vote each).
35. [ ] After 2 minutes, the poll shows **bars, % and 🏆**, plus an "ended" message.

## 11. Raid mode

36. [ ] `!raidmode on 2`. `#hangout`, `#memes`, `#desk-setups`, `#pet-pics` get a **30 s slowmode**.
37. [ ] `!raidmode off` (or wait 2 minutes). Slowmode goes back to what it was, and `#automod-log` says **Raid mode off**.

## 12. Housekeeping commands

38. [ ] `!modsummary` shows the 📊 summary with today's activity.
39. [ ] `!backup` replies "Backed up N files". A new dated folder appears in `OneDrive\Backups\outpost-modbot`.
40. [ ] `!help` with your account lists all commands; `!help` with the alt lists only member commands.

## 13. Per-server settings and the punishment ladder

41. [ ] `!settings` lists every setting; `!set maxmentions 6` then `!set maxmentions reset` changes and restores it.
42. [ ] `!setup` says "Nothing was missing" on this server (or lists what it created).
43. [ ] `!punishment 2 mute 10m`, then `!warn @alt` twice: the second warning says "automatic **mute for 10m**".
        `!punishments` shows the ladder; `!punishment 2 none` removes that step again.
44. [ ] `!pardon @alt` removes the latest warning; `!warnings @alt` shows one fewer.
45. [ ] With the alt, post `@everyone hello`: it's deleted as **Mass ping attempt**.
46. [ ] `!softban @alt test`: the alt is removed, its recent messages vanish, and it can rejoin with the invite.

## Clean up

- [ ] `!clearwarns @alt` and, if you like, remove the alt from the server.
- [ ] Delete test messages, and close any leftover test threads in `#modmail` / `#tickets`.

---

**Expected to be off:** AI review (🧠 AI flag cards) needs `ANTHROPIC_API_KEY` in `.env`.
**Next automatic events:** nightly backup at 03:00, weekly summary Monday 09:00 in `#logs`.
