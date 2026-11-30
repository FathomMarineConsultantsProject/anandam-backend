/** Safe, idempotent source integration. No existing controllers or API logic replaced.
 * Run from anandam-backend root with: node apply-invitations-integration.cjs
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
const edits = [];
function stage(file, fn) {
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute)) throw new Error(`Missing expected file: ${file}. Run from backend root.`);
  const old = fs.readFileSync(absolute, 'utf8');
  const next = fn(old);
  if (old !== next) edits.push({ absolute, old, next });
}
function insertRequired(value, anchor, addition, label) {
  if (value.includes(addition.trim())) return value;
  if (!value.includes(anchor)) throw new Error(`Expected anchor missing: ${label}. No files changed.`);
  return value.replace(anchor, anchor + addition);
}
try {
  stage('prisma/schema.prisma', old => {
    let s = old;
    s = insertRequired(s, 'enum NotificationType {\n', '  INVITATION_RECEIVED\n', 'NotificationType');
    if (!/sentMarketplaceInvitations\s+MarketplaceInvitation\[\]/.test(s)) {
      const re = /(^\s*notifications\s+Notification\[\]\s*$)/m;
      if (!re.test(s)) throw new Error('Cannot find User.notifications field; schema left unchanged.');
      s = s.replace(re, '$1\n  sentMarketplaceInvitations     MarketplaceInvitation[] @relation("InviteSender")\n  receivedMarketplaceInvitations MarketplaceInvitation[] @relation("InviteRecipient")');
    }
    if (!/model\s+MarketplaceInvitation\s*\{/.test(s)) {
      s += `\n\n// Member-to-member invitation preparation. External mail/WhatsApp/SMS delivery is NOT confirmed by this record.\nmodel MarketplaceInvitation {\n  id              String   @id @default(uuid())\n  senderId        String\n  sender          User     @relation("InviteSender", fields: [senderId], references: [id], onDelete: Cascade)\n  recipientUserId String?\n  recipientUser   User?    @relation("InviteRecipient", fields: [recipientUserId], references: [id], onDelete: SetNull)\n  inviteToken     String   @unique\n  kind            String\n  channel         String\n  recipientName   String?\n  recipientEmail  String?\n  recipientPhone  String?\n  recipientCity   String?\n  specialty       String?\n  relationship    String?\n  tone            String\n  message         String   @db.Text\n  status          String   @default("PREPARED")\n  acceptedAt      DateTime?\n  createdAt       DateTime @default(now())\n  updatedAt       DateTime @updatedAt\n\n  @@index([senderId, createdAt])\n  @@index([recipientUserId, status])\n  @@index([recipientEmail, status])\n}\n`;
    }
    return s;
  });
  stage('src/index.ts', old => {
    let s = old;
    if (!s.includes('invitationRoutes from "./routes/invitation.route"')) {
      const re = /import\s+experienceRoutes\s+from\s+["']\.\/routes\/experience\.route["'];/;
      if (!re.test(s)) throw new Error('Experience route import anchor missing. No files changed.');
      s = s.replace(re, match => `${match}\nimport invitationRoutes from "./routes/invitation.route";`);
    }
    if (!s.includes('app.use("/api/invitations", invitationRoutes);')) {
      const re = /app\.use\(["']\/api\/experiences["'],\s*experienceRoutes\);/;
      if (!re.test(s)) throw new Error('Experience route registration missing. No files changed.');
      s = s.replace(re, match => `${match}\napp.use("/api/invitations", invitationRoutes);`);
    }
    return s;
  });
  for (const { absolute, old, next } of edits) {
    fs.writeFileSync(`${absolute}.pre-invitations.bak`, old);
    fs.writeFileSync(absolute, next);
    console.log('Updated:', path.relative(root, absolute));
  }
  console.log(edits.length ? 'Source integration complete. Backups saved beside modified files.' : 'Source integration already applied. No changes needed.');
} catch (err) { console.error('Integration stopped safely:', err.message); process.exitCode = 1; }
