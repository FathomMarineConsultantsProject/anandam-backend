# Super Admin API

Arranged like the Figma "Super Admin" screens. Find the screen, use the calls under it.

## Start here

- Base URL: `https://anandam-backend.vercel.app/api` (not live yet, see [Going live](#going-live)).
- Send `Authorization: Bearer <accessToken>` of a super admin account.
- **Every path is under `/platform/admin` unless it starts with `/company`, `/programmes` or `/invitations/open`.**
- Lists take `page`, `limit` (max 100) and `q` (search), and return `rows` and `pagination`. Stat cards come in `stats` on the same call.
- Errors return `code` and `message`. Show `message` to the user.
- Export buttons: same address plus `/export`, same filters, returns a CSV file.
- Token amounts and money fields come as strings (`"12.5"`). Totals the server adds up come as numbers.

"Existing" means the call was already there and is reused. Everything else is new.

## 1. Overview

| On screen | Call | Gives you |
|---|---|---|
| Top cards | `GET /overview` (existing, extended) | `members, practitioners, resorts, companies` |
| Token cards | `GET /overview` | `tokens { allocated, consumed, available, allocatedThisMonth }` |
| Live now | `GET /overview/live` | `seafarersOnline, shipsConnected, sessionsInProgress, familiesBrowsing, change, refreshedAt` |
| Live activity feed | `GET /overview/activity?limit=10` | `rows [{ type, title, detail, location, at }]` |
| User growth | `GET /analytics/growth` | `totalUsers, newRegistrations, activeUsers` (each with `value` and `previous`), `series` for the charts |
| Users by type, Company association | same call | `usersByType, companyAssociation` |
| Platform engagement | `GET /analytics/engagement` | `features [{ label, users, percent }]` |
| Bookings per month, by port, Net revenue | `GET /analytics/marketplace` | `bookingsPerMonth, bookingsByPort, revenue { total, creditNotes, sources }` |
| Provider invitations, Consultations | `GET /analytics/providers` | `invitations, consultations` |

- Date buttons (growth, engagement, revenue): `period=TODAY|YESTERDAY|WEEK|MONTH|CUSTOM`. For custom add `from=YYYY-MM-DD&to=YYYY-MM-DD`.
- `change` under Live now is `null` until there is a reading from about an hour ago.

## 2. Token Billing

| On screen | Call | Send |
|---|---|---|
| Invoice table and token cards | `GET /invoices` | `status=PAID\|UNPAID\|CANCELLED` |
| Raise invoice | `POST /invoices` | `requestId, buyerType (USER or COMPANY), buyerId, tokens, amount`, optional `currency, invoiceDate, status, notes` |
| Download invoice | `GET /invoices/:id/pdf` | |
| Export | `GET /invoices/export` | |

- `requestId`: make a new random string (8 or more characters) when the popup opens. Pressing the button twice then raises only one invoice.
- `amount` includes tax. Business and tax details are added automatically.
- A paid invoice adds the tokens straight away.

## 3. People

### Users

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /users` (existing, extended) | `type=SEAFARER\|FAMILY\|INDIVIDUAL\|PRACTITIONER\|RESORT_OWNER`, `companyId`, `assigned=ASSIGNED\|UNASSIGNED`, `status=ACTIVE\|SUSPENDED` |
| Export | `GET /users/export` | same |
| User drawer | `GET /users/:id` (existing, extended) | |
| Add tokens (one) | `POST /users/:id/tokens` (existing) | `amount, requestId`, optional `reason` |
| Add tokens (selected) | `POST /users/bulk/tokens` | `userIds[], amount, requestId` |
| Suspend or reactivate | `PATCH /users/:id/status` | `status: SUSPENDED or ACTIVE` |
| Change status (selected) | `POST /users/bulk/status` | `userIds[], status` |
| Assign company | `POST /users/assign-company` | `userIds[], companyId` |
| Remove company | `DELETE /users/:id/company` | |
| Remove account | `DELETE /users/:id` | |

- Bulk actions take up to 100 people.
- Suspending signs the person out and blocks sign-in.
- **Remove account is permanent.** With no payments or invoices the account is deleted completely. Otherwise the personal details, files and sign-in are wiped and only the money records stay (`financialRecordsKept: true`).
- Removal is refused (`ACCOUNT_HAS_PENDING_MONEY`) while a payment is on hold or a payout is open.

### Practitioners

| On screen | Call | Send |
|---|---|---|
| List with speciality, services, status | `GET /practitioners` (existing, extended) | `filter=<approval status>`, `status=ACTIVE\|SUSPENDED` |
| Drawer with profile, services, programmes | `GET /practitioners/:id` (existing, extended) | |
| Suspend, reactivate, remove, add tokens | the Users calls above | use the practitioner's `user.id` |

- This list always shows 20 per page.
- "Suspend account" means `PATCH /users/:id/status`. The older approval screen (`/admin/practitioners`) only hides the profile.

## 4. Resorts & Ashrams

| On screen | Call | Send |
|---|---|---|
| List | `GET /resorts` | `status=DRAFT\|PUBLISHED\|UNPUBLISHED\|SUSPENDED`, `propertyType` |
| Export | `GET /resorts/export` | same |
| Resort drawer with rooms, listings, bookings | `GET /resorts/:id` | |
| Suspend, reactivate, remove, add tokens | the Users calls above | use `owner.id` |

## 5. Programme Studio

`source=PRACTITIONER` or `source=RESORT` switches between the two tabs.

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /programmes` | `source, type, status=DRAFT\|PUBLISHED\|COMPLETED, from, to` |
| Export CSV | `GET /programmes/export` | same |
| Programme drawer | `GET /programmes/:id?source=` | |
| View enrolled users | `GET /programmes/:id/enrolments?source=` | |

## 6. Invitations

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /invitations` | `type=USER\|FAMILY\|PRACTITIONER\|RESORT`, `status=PENDING\|ACCEPTED\|EXPIRED\|CANCELLED` |
| Send invitation | `POST /invitations` | `invitedAs, name, email`, optional `message` |
| Invitation drawer | `GET /invitations/:id` | |
| Resend | `POST /invitations/:id/resend` | once a minute |
| Cancel | `POST /invitations/:id/cancel` | pending only |

- Invitations last 14 days and become `ACCEPTED` when that email registers.
- Sending returns `emailSent` and `signupPath`.

## 7. Fleet Care

### Companies

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /companies` | `plan=ESSENTIAL\|PLUS\|COMPLETE`, `status=ACTIVE\|EXPIRED\|SUSPENDED` |
| Export | `GET /companies/export` | same |
| Add company | `POST /companies` | `name, email, plan, subscriptionAmount, vessels, berths`, plus any other drawer field |
| Company drawer | `GET /companies/:id` | |
| Edit or renew | `PATCH /companies/:id` | only the fields that change |
| Suspend or reactivate | `PATCH /companies/:id/status` | `status` |
| Remove company | `DELETE /companies/:id` | its people are unlinked, not removed |
| Linked users | `GET /companies/:id/users` | |
| Add users | `POST /companies/:id/users` | `userIds[]` |
| Remove users | `DELETE /companies/:id/users` | `userIds[]` or `all: true` |

- The company code is created automatically.
- Other fields: `industry, location, registeredAddress, website, phone, adminName, adminDesignation, adminEmail, adminPhone, perBerthMonthly, currency, billingCycle, includedTokens, startDate, expiryDate, paymentStatus, fleetTypes[], crewNationalities[]`.
- Sending a new `startDate` records a renewal, unpaid unless you also send `paymentStatus`.

### Proposal requests

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /proposals` | `status=NEW\|IN_DISCUSSION\|CLOSED` |
| Export | `GET /proposals/export` | same |
| Drawer | `GET /proposals/:id` | |
| Change status, add note | `PATCH /proposals/:id` | `status, notes` |

## 8. Bookings

| On screen | Call | Send |
|---|---|---|
| List and cards | `GET /bookings?type=ALL` (existing, extended) | `type=ALL\|CONSULTATION\|PROGRAMME\|RESORT`, `status=AWAITING_CONFIRMATION\|CONFIRMED\|COMPLETED\|CANCELLED` |
| Booking drawer | `GET /bookings/:id?type=` (existing, extended) | the row's `type` |

- Always send `type` on the list. Without it you get the old list.
- The consultation drawer keeps the old detailed statuses (`PENDING`, `TIME_PROPOSED` and so on).

## 9. Money (in the flow, no screens yet)

| Section | Call | Send |
|---|---|---|
| Business and tax settings | `GET /billing-settings`, `PUT /billing-settings` | company, bank and tax fields, `invoicePrefix`, `coinPrices [{ tokens, price, currency }]` |
| Requests, orders, programme bookings | `GET /sales` | `type=REQUEST\|ORDER\|PROGRAMME, from, to` |
| Monthly sales | `GET /sales/monthly` | `from, to, currency` |
| Export sales | `GET /sales/export` | |
| Invoices | see [Token Billing](#2-token-billing) | |
| Expenses and bills | `GET /expenses`, `POST /expenses` | `type=EXPENSE\|BILL, vendor, category, amount`, optional `taxAmount, spentOn, dueDate, status, notes` |
| Credit notes | `GET /credit-notes`, `POST /credit-notes` | `invoiceId, amount, reason` (paid invoices only) |
| Payment records | `GET /receipts`, `POST /receipts` | `invoiceId, amount` marks an invoice paid, otherwise `category, payerName, amount` |
| Profit and loss | `GET /profit-loss` | `from, to, currency` (last 12 months by default) |
| Export report | `GET /profit-loss/export` | |

- Profit and loss = payments received, minus credit notes, minus expenses.
- `category`: `TOKENS, FLEET_PLAN, PROVIDER_SUBSCRIPTION, OTHER`.

## Calls for the rest of the app

The admin screens stay empty until the app uses these.

| Who | Call | Send |
|---|---|---|
| Anyone (proposal form) | `POST /company/proposals` | `company, contactName, email, plan, vessels, berths`, optional `phone, amount, perBerthMonthly` |
| Member | `POST /company/join` | `code` |
| Member | `GET /company/me` | |
| Signed in | `GET /programmes` | |
| Signed in | `POST /programmes/:id/enrol`, `DELETE /programmes/:id/enrol` | `source` |
| Practitioner | `GET /programmes/mine`, `POST /programmes`, `PATCH /programmes/:id` | `name, type, category, description, coverImageUrl, audience, format, venue, address, startDate, endDate, startTime, timeZone, durationMinutes, sessions, frequency, capacity, price, currency, status` |
| Invitation email | `GET /invitations/open/:token` | called by the email itself |
| Booking form | existing booking request | add `port` to fill "Bookings by port" |

## Not there yet

- Paid programme sign-ups stay "awaiting confirmation". There is no payment step for programmes.
- Gift pool and SeaLens feed items, and engagement for Community, AI wellness tools and Blogs, stay empty until those features record activity (`recordActivity` in `src/services/activity.service.ts`).
- Provider subscription revenue shows only when recorded as a payment with that category.
- Tokens on a company invoice sit in the company's balance. Nothing spends them yet.
- An invoice cannot be cancelled, and a credit note does not take tokens back.

## Going live

1. Apply `prisma/migrations/20261216000000_superadmin` to the database **before** the new code is deployed. Sign-in reads a new column, so if the code goes first nobody can log in. The change only adds; it deletes and renames nothing.
2. Optional environment values for invitation emails: `API_PUBLIC_URL`, `FRONTEND_URL`.
