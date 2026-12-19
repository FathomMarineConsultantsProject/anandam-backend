# Fleet Care API

For the Fleet Care page, the company admin dashboard and company members. The Super Admin side (proposal queue, companies, plan prices, token requests) is in the [Super Admin guide](superadmin-api.md), section 7.

## Start here

- Base URL: `https://anandam-backend.vercel.app/api`. Every path below starts with `/company`.
- Send `Authorization: Bearer <accessToken>` except where it says "Anyone".
- Lists take `page`, `limit` (max 100) and `q`, and return `rows` and `pagination`.
- Errors return `code` and `message`. Show `message` to the user.
- Token amounts come as strings (`"12.5"`). Send amounts as strings or numbers.
- Everything under `/company/admin` belongs to the signed-in company admin and only shows their own company. A super admin can add `?companyId=` to look at any company.
- If the company is suspended or expired, every `/company/admin` call except `/plan` returns `409 COMPANY_NOT_ACTIVE`.

## The Company Admin role

- A company's admin has the role `COMPANY_ADMIN`. It comes from `role` in the sign-in and `/auth/me` responses.
- It is still a member account: they keep every member screen (Home, Day, Mood, Work/rest, Fitness, Marketplace, Emergency, appointments) and get the Admin tab on top. Show the Admin tab when `role` is `COMPANY_ADMIN`.
- The role is set when super admin accepts the proposal and the admin's account is linked, or when the admin activates with the emailed token.
- It goes back to `USER` when super admin changes the company's admin email, clears it, or deletes the company.
- After sign-in, `COMPANY_ADMIN` goes to the normal dashboard with the Admin tab, not to a separate app.
- `GET /company/me` also returns `isAdmin` and `adminOf` for the same purpose.

## How a company gets set up

1. A visitor builds a plan on the Fleet Care page and submits the proposal form.
2. Super admin follows up by email (Pending, then In discussion). Payment happens outside the app.
3. Super admin saves the proposal as **Accepted**. The company is created, paid, and its admin is emailed.
4. The admin signs in with the approved email. If they have no account, the email carries an activation link: they sign up with that email, then call `POST /company/admin/activate` with the token from the link.
5. The admin opens the dashboard and shares the company's invite link. Members open the link, sign in or sign up, and join.

## 1. Fleet Care page (marketplace)

| On screen | Call | Send |
|---|---|---|
| Plan cards, price per berth, "Everything in each plan" table | `GET /company/plans` (anyone) | |
| Build your plan, live price | `POST /company/quote` (anyone) | `plan, vessels, crewPerVessel, contractMonths` |
| Submit proposal | `POST /company/proposals` (anyone) | `company, contactName, email, role, plan, vessels, crewPerVessel, contractMonths`, optional `phone, message` |

- `plans` gives `plan, name, tagline, popular, highlights[], perBerthMonthly, currency`. The prices are whatever super admin set.
- `features` gives the comparison table: `rows [{ label, values { ESSENTIAL, PLUS, COMPLETE } }]`. A value is `true`, `false` or text, and `note` is the small grey line under the label (or null).
- `contractMonths` is 4, 6, 9 or 11.
- The quote also returns `coverage`, which fills the six summary cards: `berths, seafarersCovered, familyMembers, familyIncluded, wellnessCreditsPerSeafarer, counsellingSessionsPerSeafarer` (null means no yearly limit) and `cadetsAndTrainees` ("Free"). Family members are worked out as 2.4 per seafarer covered, from the sample numbers in the design. On Essential, `familyIncluded` is false because families are an add-on there.
- The quote returns `berths` (vessels times crew per vessel), `annualAmount`, `contractAmount`, `perBerthMonthly`, `currency`, `seafarersCovered`, `includedTokens`. The amount on a submitted proposal is worked out again on the server, so a changed price in the browser has no effect.
- Submitting returns `201` with `id, status, quote`. One email can send 3 proposals a day.
- `name` also works for `contactName`, and `notes` for `message`.

## 2. Joining a company (members)

| Step | Call | Send |
|---|---|---|
| Invite page shows the company name | `GET /company/join/:code` (anyone) | |
| Join | `POST /company/join` | `code` |
| Leave | `POST /company/leave` | |
| Who am I (admin tag, current company) | `GET /company/me` | |

- The invite link is `https://<frontend>/join/<code>`. Take the `code` from the link.
- The preview returns `company { name }`, `open` (false when the plan is full, suspended or expired) and `status`. A wrong code is `404`.
- A new person signs up first, then calls `POST /company/join` with the token they get. Existing users just call it.
- `409` errors to handle: `COVERAGE_FULL` (no berths left), `ALREADY_LINKED` (in another company), `IS_COMPANY_ADMIN`, `COMPANY_NOT_ACTIVE`.
- `GET /company/me` returns `company` (the one they belong to, or null), `isAdmin`, and `adminOf { id, name, plan, status, inviteLink }` when they are an admin. Use `isAdmin` for the admin profile tag.
- When someone joins with an email that has a pending invite, the invite becomes accepted.

## 3. Admin dashboard

The tabs in the Figma are Overview, Users, Reports, Token Management, Invite and Company Plan.

### Date ranges

Overview and Reports take `range=yesterday|this_week|this_month|last_month|last_3_months|last_6_months|custom` (default `this_month`). For `custom` also send `from` and `to` (`YYYY-MM-DD`, up to 400 days).

### Privacy rule

Figures from fewer than 10 people are hidden, as the public page promises. When that happens the number comes back as `null`, `suppressed.wellbeing` or `suppressed.workRest` is true, and the charts come back empty. Show "Not enough data" for those. Individual answers are never returned.

### Overview

| On screen | Call |
|---|---|
| Whole tab | `GET /company/admin/overview?range=` |

Returns:

- `kpis`: `moodLevel`, `energyLevel`, `stressLevel` (each `{ value, outOf, label }`), `sleepRecovery` and `physicalWellbeing` (each `{ percent, label }`), `workRestComplianceRate`, `checkInParticipants`, and the token cards `tokensReceived, tokensAllocated, tokensAvailable`.
- `mental`: `mood`, `energy`, `stress`. Each has `bins [{ key, label, count, percent }]` and `headline { label, percent }` for the number in the middle of the ring.
- `trends [{ date, mood, energy, stress }]`: percent values, one point per day, week or month depending on the range.
- `workRest`: `recordedViolations, averageDailyWorkHours, averageDailyRestHours, complianceTrend [{ date, percent }]`.
- `concerns [{ key, label, percent }]`, biggest first.
- `period`, `minimumGroup`, `suppressed`.

### Users

| On screen | Call | Send |
|---|---|---|
| KPIs, table, search, filter | `GET /company/admin/users` | `q`, `type=ALL\|CREW\|FAMILY`, `page` |
| Member drawer | `GET /company/admin/users/:id` | |
| Suspend a member | `POST /company/admin/users/:id/suspend` | |
| Reactivate a member | `POST /company/admin/users/:id/reactivate` | |
| Remove a member | `DELETE /company/admin/users/:id` | |

- `stats`: `totalMembers, crewMembers, familyMembers, lowTokens`.
- Row: `id, name, email, memberType (CREW or FAMILY), userType (SEAFARER, FAMILY or INDIVIDUAL, the tag in the allocation pop-up), tokensAllocated, tokensLeft, joinedAt`.
- The drawer returns `name, email, country, memberType, memberSince, tokensLeft`, `tokens { totalAllocated, lastAllocationAt, history [{ allocationId, tokens, date }] }` and `family { total, connections [{ name, relation, joined, joinedAt }], memberOf }`. There is no phone number: the app does not store one for members.
- Rows and the drawer carry `status` (`ACTIVE` or `SUSPENDED`). Suspending blocks that person's whole Anandüm sign-in and signs them out, not just their company membership. Reactivating restores it. Both return `{ id, status, changed }`.
- Removing unlinks the person from the company. Their Anandüm account and any tokens they already received stay. The company admin cannot see or add other Anandüm users.

### Reports

| On screen | Call | Send |
|---|---|---|
| KPIs, insights, performance summary | `GET /company/admin/reports` | `range` |
| Download report (PDF) | `GET /company/admin/reports/download` | `range` |
| Report history | `GET /company/admin/reports/history` | optional `month` (1 to 12), `year` |
| View a past report | `GET /company/admin/reports/:period` | `period` like `2026-11` |
| Download a past report (PDF) | `GET /company/admin/reports/:period/download` | |

- The reports call returns what Overview returns, plus `performance`: ten rows `{ key, measure, thisPeriod, previousPeriod, unit, change { value, unit } }` for the "Wellbeing performance summary" table. `change` is null when either side is hidden.
- History rows are `{ key, name, title, from, to }`, newest first, one per past month since the company started. The current month is not listed.
- Reports are built when you ask for them. Nothing is stored.
- PDF calls return a file. Open them in a new tab or fetch with the token and save the blob.

### Token Management

| On screen | Call | Send |
|---|---|---|
| Three cards | `GET /company/admin/tokens` | |
| Allocation history, search, date filter | `GET /company/admin/tokens/allocations` | `q`, `range=all\|last_7_days\|last_30_days\|last_90_days\|custom`, `from, to`, `page` |
| Export CSV | `GET /company/admin/tokens/allocations/export` | same |
| Allocation details and recipients | `GET /company/admin/tokens/allocations/:id` | |
| Allocate tokens | `POST /company/admin/tokens/allocate` | `userIds[]`, `amount` (per member) |
| Request additional tokens | `POST /company/admin/tokens/requests` | `tokens`, optional `note` |
| Past requests | `GET /company/admin/tokens/requests` | |

- Cards: `received`, `allocated`, `available`, `lastReceivedAt`.
- History row: `id, reference (ALC-XXXXXXXX), createdAt, recipients ("20 users" or the person's name), userCount, perUser, total, allocatedBy`.
- Allocate takes the tokens from the company pool and adds them to each member's wallet. Only members of that company can be chosen, up to 200 at once. Errors: `INSUFFICIENT_TOKENS`, `DUPLICATE_REQUEST` (the same allocation twice within 10 seconds), `USER_NOT_FOUND`.
- A request has `reference` (like `TRQ-1A2B3C`). The note can be sent as `note` or `message`.
- A request goes to super admin, who adds the tokens or declines. The admin gets a notification either way. At most 3 requests can be open.

### Invite

| On screen | Call | Send |
|---|---|---|
| KPIs and history | `GET /company/admin/invites` | `status=PENDING\|ACCEPTED\|EXPIRED\|CANCELLED`, `type=USER\|FAMILY`, `q`, `page` |
| Invitation drawer | `GET /company/admin/invites/:id` | |
| Send invitations | `POST /company/admin/invites` | `invites: [{ email, name?, invitedAs?, message? }]` or `emails: []`, up to 25. `invitedAs` is `USER` (default) or `FAMILY` (also accepts `FAMILY_MEMBER`). `message` can also be sent once at the top level for everyone. |
| Resend | `POST /company/admin/invites/:id/resend` | pending or expired only |
| Cancel | `POST /company/admin/invites/:id/cancel` | pending only (`/revoke` does the same) |
| Copy invite link | `GET /company/admin/invite-link` | |
| Make a new link | `POST /company/admin/invite-link/regenerate` | the old link stops working |

- `stats`: `total, pending, accepted, expired, cancelled`. The Figma cards show total, pending and accepted.
- Row and drawer: `id, name, email, invitedAs, message, status, sentAt, expiresAt, sentCount`. "Invited as" shows User or Family member from `invitedAs`. "Personal message" shows `message` or a dash.
- An invitation expires 14 days after it was last sent. After that its `status` reads `EXPIRED` and only Resend is offered. Resending starts a new 14 days.
- Sending returns `results [{ email, id, status, emailSent }]` with `status` one of `SENT, ALREADY_MEMBER, RECENTLY_SENT, INVALID_EMAIL, INVALID_TYPE`.
- Every invite email carries the company's one shared link, plus the personal message if there is one. The link itself never expires. Expiry and cancelling only change that invitation record in the list. To stop the shared link, make a new one. Someone who joins through the link is marked `ACCEPTED` whatever the record said.
- Resend waits a minute between sends and stops after 10.

### Company Plan

| On screen | Call |
|---|---|
| Company details, purchased plan, coverage and benefits | `GET /company/admin/plan` |
| Save profile | `PATCH /company/admin/profile` |

Returns `company`, `admin`, `plan { plan, name, perBerthMonthly, currency, subscriptionAmount, billingCycle, startDate, expiryDate, renewalDate, paymentStatus, status }`, `coverage { vessels, berths, linked, coverageLeft }`, `tokens`, `benefits { highlights[], features [{ label, value }] }`, `inviteLink`. `company` also has `joinedAt` and `activatedAt`, `coverage` has `crewEligibility` and `familyAccess`, and `inclusions [{ label, included }]` is the "Plan inclusions and benefits" list. These calls still work when the plan is suspended or expired.

Save profile takes any of `registeredAddress, country, location, website, phone, industry, adminName, adminDesignation, adminPhone`. The company's name, email, plan and the admin's email can only be changed by super admin.

### Header button

"Copy invite link" is `inviteLink` from `GET /company/me`, or `GET /company/admin/invite-link`.

### Activating the admin account

| Step | Call | Send |
|---|---|---|
| Admin opens the link from the approval email after signing up | `POST /company/admin/activate` | `token` |

- The email link looks like `https://<frontend>/company/activate?token=...`. Read `token` from it. The person must be signed in with the same email the company approved.
- Errors: `INVALID_TOKEN` (used or wrong), `WRONG_ACCOUNT` (different email), `ALREADY_LINKED` (that account belongs to another company).
- If the admin already had an account when the proposal was accepted, they are linked straight away and need no token.

## Not covered

- Company payments stay outside the app for now, as agreed.
- There is no automatic renewal. Super admin edits the company (`startDate`) to renew.
- Work-rest compliance here is a daily check: at least 10 hours rest and at most 14 hours work in a recorded day. The full weekly MLC check is not part of the company reports.
