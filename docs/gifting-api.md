# Gifting API

Members send tokens to a family member or a crewmate. The sender picks an amount, a card design and an optional message, then sends now or on a date. The recipient opens the gift and claims the tokens into their wallet. It follows the "gifting flow" in Figma. Recipients get tokens, not a booking: a hotel or event idea goes in the message.

All calls need a signed-in member. Paths start with `/api/gifts`. Errors look like `{ code, message }`.

## The flow, step by step

| Figma step | Call |
|---|---|
| Tokens drawer, Gifts tab | `GET /gifts/received` and `GET /gifts/sent` |
| Click Gift tokens | `GET /gifts/options` |
| Select recipient: Family member or Crewmate | `GET /gifts/recipients?type=FAMILY` or `CREWMATE` |
| Enter token amount, sufficient tokens? | `GET /gifts/options` gives the balance. `POST /gifts` answers `INSUFFICIENT_TOKENS` when short |
| Contact Anandüm for more tokens | `POST /gifts/token-requests` |
| Additional tokens issued | Super admin resolves the request, the member gets a notification |
| Gift card design and message | sent with `POST /gifts` |
| Send now or schedule | `delivery` and `deliverAt` in `POST /gifts` |
| Review, then Confirm | `POST /gifts` (tokens are taken here) |
| Gift scheduled | the response, and `GET /gifts/sent?status=SCHEDULED` |
| Notify recipient | automatic notification now, or on the date |
| Recipient opens, claims | `POST /gifts/:id/open`, `POST /gifts/:id/claim` |

## Options

`GET /gifts/options`

Returns the member's `balance`, the card `designs` (`id`, `name`), `recipientTypes` (`FAMILY` and `CREWMATE`, each with `available` and `count`), `limits` and `pendingTokenRequest` (null or the open request).

Limits: `minTokens` 1, `maxTokens` 1000, `maxDecimals` 2, `messageMax` 300, `maxScheduleDays` 90, `expiryDays` 30, `perHour` 20, `maxTokenRequest` 10000. Set `GIFT_MAX_TOKENS`, `GIFT_EXPIRY_DAYS`, `GIFT_MAX_SCHEDULE_DAYS` and `GIFT_PER_HOUR` in the environment to change them.

Designs: `ocean`, `sunrise`, `lighthouse`, `compass`, `anchor`, `celebration`. These are placeholder ids until the card designs are final.

## Recipients

`GET /gifts/recipients?type=FAMILY|CREWMATE&q=name&limit=30`

- **FAMILY:** the other people in the sender's family, with `relation`.
- **CREWMATE:** other active members of the sender's own company, with `rank`. Nobody outside the company is ever listed.
- With no family or no company the list is empty and `reason` says why.

## Send a gift

`POST /gifts`

```json
{
  "recipientType": "FAMILY",
  "recipientId": "user-id",
  "tokens": 200,
  "design": "ocean",
  "message": "Thinking of you at home",
  "delivery": "NOW",
  "deliverAt": "2027-01-05",
  "idempotencyKey": "any unique string for this attempt"
}
```

- `delivery` is `NOW` or `SCHEDULED`. `deliverAt` is only needed for `SCHEDULED` and may be a date (`2027-01-05`, taken as the start of that day in UTC) or a full date and time. It must be in the future and within 90 days.
- `tokens` is 1 to 1000 with at most 2 decimals.
- Send the same `idempotencyKey` (or an `Idempotency-Key` header) on a retry. The same gift comes back with `duplicate: true` and nobody is charged twice.
- The tokens leave the sender's wallet on confirm, including for scheduled gifts. Everything happens in one transaction.

Reply `201`: `{ duplicate, gift, balance }` where `balance` is the sender's new balance.

Refusals:

| Code | Meaning |
|---|---|
| `INSUFFICIENT_TOKENS` (409) | Includes `balance`, `required`, `shortBy`, `canRequestMore`. Show the "contact Anandüm" step |
| `RECIPIENT_NOT_ALLOWED` (422) | Yourself, not in your family or company, or an account that can't receive gifts |
| `INVALID_TOKEN_AMOUNT`, `INVALID_TOKEN_PRECISION`, `TOKEN_AMOUNT_TOO_LOW`, `TOKEN_AMOUNT_TOO_HIGH` (422) | Bad amount |
| `INVALID_VALUE` (422) | Unknown design or recipient type |
| `MISSING_DATE`, `INVALID_DATE`, `DATE_IN_PAST`, `DATE_TOO_FAR` (422) | Bad delivery date |
| `TOO_MANY_GIFTS` (429) | More than 20 gifts in an hour |

## The gift object

```json
{
  "id": "...",
  "direction": "SENT",
  "status": "SENT",
  "tokens": 200,
  "recipientType": "FAMILY",
  "design": { "id": "ocean", "name": "Open ocean" },
  "message": "Thinking of you at home",
  "sender": { "id": "...", "name": "Arun Kumar", "avatarMode": "INITIALS", "avatarId": null },
  "recipient": { "id": "...", "name": "Asha Kumar", "avatarMode": "INITIALS", "avatarId": null },
  "scheduled": false,
  "deliverAt": "...", "deliveredAt": "...", "opened": true, "openedAt": "...",
  "claimedAt": null, "cancelledAt": null, "returnedAt": null, "expiresAt": "...",
  "canCancel": false, "canClaim": false, "createdAt": "..."
}
```

Statuses:

| Status | Meaning |
|---|---|
| `SCHEDULED` | Paid for, waiting for the delivery date. Only the sender sees it |
| `SENT` | Delivered, waiting for the recipient to claim |
| `CLAIMED` | Tokens are in the recipient's wallet |
| `CANCELLED` | Sender cancelled a scheduled gift, tokens refunded |
| `EXPIRED` | Not claimed within 30 days of delivery, tokens refunded to the sender |
| `RETURNED` | The recipient could no longer receive it on the delivery date (left the family or company, or suspended), tokens refunded |

The recipient only ever sees `SENT`, `CLAIMED` and `EXPIRED`.

## Lists and detail

- `GET /gifts/sent?status=&page=&limit=` returns `{ rows, pagination, stats: { scheduled, awaitingClaim } }`.
- `GET /gifts/received?status=SENT|CLAIMED|EXPIRED` returns `{ rows, pagination, stats: { unclaimed } }`. Use `unclaimed` for the badge on the Gifts tab.
- `GET /gifts/:id` returns `{ gift }` for the sender or recipient. Anyone else gets 404, and so does the recipient for a gift that is still scheduled.

## Open and claim

- `POST /gifts/:id/open` marks the gift opened (recipient only, safe to repeat). Returns the gift with its message.
- `POST /gifts/:id/claim` adds the tokens to the recipient's wallet. Returns `{ gift, balance }`. The sender gets a notification. Claiming twice, or two taps at once, credits once and answers `ALREADY_CLAIMED` (409). A gift past its expiry answers `GIFT_EXPIRED` (410) and goes back to the sender.

## Cancel

`POST /gifts/:id/cancel` is for the sender and only while the gift is `SCHEDULED`. The tokens go straight back. After delivery it answers `CANNOT_CANCEL` (409).

## More tokens

When the sender is short, show the "contact Anandüm" step. It uses these calls:

- `POST /gifts/token-requests` with `{ tokens, note }`. One open request at a time (`REQUEST_PENDING`). Super admins get a notification.
- `GET /gifts/token-requests` lists the member's own requests: `PENDING`, `ISSUED` (with `issuedTokens`), `DECLINED`.

Super admin:

- `GET /platform/admin/gift-token-requests?status=PENDING|ISSUED|DECLINED` with the member's name, email and current balance.
- `POST /platform/admin/gift-token-requests/:id/resolve` with `{ action: "ISSUE" | "DECLINE", tokens?, reason? }`. `ISSUE` adds the tokens (default: what was asked) and notifies the member. Both outcomes are in the audit log.

## Delivery and expiry

Scheduled gifts are delivered and old unclaimed gifts are expired by the existing `/api/cron/sweep`. The same work also runs whenever a member opens the gift lists or the options call, so nothing waits on the cron to be seen.

## Wallet history

Every movement shows in the token history with a `featureKey` and the gift id as `referenceId`: `GIFT_SENT`, `GIFT_RECEIVED`, `GIFT_REFUND` and `GIFT_TOP_UP`.

## Rules worth knowing

- Recipient rules are checked when the gift is sent and again on the delivery date. Once a gift is delivered, the recipient can still claim it, even after leaving the family or company.
- A suspended account cannot claim.
- Notifications reuse the existing payment type, with `entityType: "GIFT"` and the gift id in `entityId`.
- The existing family token send (`POST /family/tokens/send`) is untouched.

## Defaults I chose

The Figma flow and the meeting summary left these open, so I picked a default for each. All of them can change.

- **Eligible tokens:** I decided the whole wallet balance counts. Figma asks "sufficient eligible tokens?" but does not say what makes a token ineligible.
- **Crewmate:** I decided it means another active member of the sender's own company. Someone from a different company can never be gifted.
- **Family member:** I decided it means someone in the sender's family group.
- **Amounts:** I set 1 to 1000 tokens per gift, up to 2 decimals. 1000 matches the existing family token send.
- **Scheduling:** I allowed delivery up to 90 days ahead. A date without a time counts as the start of that day in UTC.
- **Expiry:** I set 30 days from delivery. After that the tokens go back to the sender.
- **Taking the tokens:** I take them at confirm, even for a scheduled gift. If the delivery date arrives and the recipient no longer qualifies, the tokens go back to the sender.
- **Cancelling:** I let the sender cancel only a scheduled gift. Once delivered, it can't be called back.
- **Claiming:** I let a delivered gift be claimed even if the recipient has left the family or company since, but not by a suspended account.
- **Hourly limit:** I set 20 gifts an hour per sender.
- **Message:** I capped it at 300 characters.
- **Card designs:** I used six placeholder ids until the final designs exist.
- **More tokens:** I limited a member to one open request at a time, up to 10000 tokens. Super admin can issue a different number than asked.
- **Notifications:** I reused the existing payment notification type instead of adding a new one, so no extra database change was needed.

## What changed in the project

- Two new tables, `Gift` and `GiftTokenRequest`, with the migration `20261222000000_gifting`.
- A new `/api/gifts` route group, and two Super Admin routes under `/platform/admin/gift-token-requests`.
- `/api/cron/sweep` now also delivers due gifts and expires old ones, and its reply includes a `gifts` count.
- The existing family token send is untouched.

## Not covered

- Card design artwork and the final list of designs.
- Email to the recipient. The notification inside the app is the only message.
- Fleet Care gift-home benefits and contract gift allowances (Fleet Care 049, 074 and 082). These can build on gifts later.
