# Monitoring and alerts

[Back to the README](../README.md)

## Monitoring history

The same background poll that drives alerts also records a metrics sample
per server every minute, whether or not Telegram alerts are configured.
Each server's Monitoring tab charts CPU, memory, and disk percentage, load
average, and network receive/send rates over the last 1 hour, 6 hours,
24 hours, 7 days, or 30 days, with min/average/max summaries, uptime
percentage, and the downtime periods in the selected range. Offline samples
break the chart line and downtime is shaded. The fleet cards carry a small
CPU sparkline for the last hour.

Samples are kept per server in `DATA_DIR/metrics/<server-id>.json` with
tiered retention so the files stay small: raw one-minute samples for
24 hours, 5-minute averages up to 7 days, hourly averages up to 30 days,
then dropped. Averaged points remember how much of their bucket was
offline, so uptime stays honest; downtime periods older than a day are
approximate to within their bucket. Deleting a server deletes its metrics
file. History only exists from when this version started polling — there
is no backfill. Disk percentage is the root filesystem, and network rates
come from the counters of the interface holding the default route (the
first sample after a restart or an outage has no rate).

## Telegram alerts

Alerts are configured in Settings, in the Alerts section:

1. Create a bot by messaging [@BotFather](https://t.me/BotFather) on
   Telegram and sending `/newbot`. It replies with a bot token.
2. Send your new bot any message so it is allowed to reply to you. To alert
   a group instead, add the bot to the group.
3. Find the chat ID: message [@userinfobot](https://t.me/userinfobot) for
   your own ID, or add the bot to the group and check the group's ID there.
   Group chat IDs are negative numbers.
4. Paste the bot token and chat ID into Settings, pick which rules apply
   (server offline, CPU, memory, and disk thresholds), save, then use
   **Send test message** to confirm delivery.

Servup then checks every server once a minute. A message goes out when a
problem starts, a recovery message when it clears, and a reminder every
30 minutes while it stays active — not one message per check. The bot token
is stored encrypted with the same master key as SSH credentials and is never
shown again after saving; remove it in Settings to pause alerts.
