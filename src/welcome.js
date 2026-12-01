// Builds the welcome message from the template in config.json.
// Placeholders: {user} mention, {username}, {server}, {count} member number, {rules} rules channel link.

export function formatWelcome(template, { userId, username, server, count, rulesChannelId }) {
  const values = {
    user: `<@${userId}>`,
    username,
    server,
    count: count ?? '?',
    rules: rulesChannelId ? `<#${rulesChannelId}>` : 'the rules',
  };
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
}
