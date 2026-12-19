# Company Admin

The company admin is the admin page for one Fleet Care company. This page covers who they are, the decisions I made about them, and the calls behind each screen. The full request and response details are in the [Fleet Care API guide](fleetcare-api.md).

## Company admin

I decided to go with the name "company admin" for the sub-admin. It reads differently to the people inside a company than a super admin would, so there are two admins: the company admin for one company, and the super admin above all of them.

- A company admin manages their own company's people and nothing else. They can't see any other user on Anandüm, and they can't see another company.
- It is a role of its own, `COMPANY_ADMIN`.
- They are still a normal member, so they keep Home, Day, Mood, Work/rest, Fitness, Marketplace and Emergency, with an Admin tab added. The frontend shows that tab when `role` is `COMPANY_ADMIN`.
- The role is set when the company is approved and the admin's account is linked, or when they activate with the emailed token. It goes back to a normal member if I change or clear the admin email, or delete the company.
- Only super admin can look at any company, by adding `?companyId=` to the company admin calls.

## Decisions I made

**Plans and proposals**
- The three plan prices start at the public page values: Essential $9, Plus $16 and Complete $26, per berth per month, in USD. Super admin can edit all three.
- I use the public page's dollar prices, not the rupee amounts on some Figma screens. The sample numbers in the design don't have to match.
- Proposal statuses are Pending, In discussion, Accepted and Rejected. The cards show New requests (pending), In discussion and Closed (accepted plus rejected).
- In discussion starts after they send their message and I go back and forth with them.
- Accepting a proposal is the approval. It creates the company, marks it paid, makes the invite link, gives the tokens and emails the admin.
- Payments stay off the app for now. Super admin accepts the proposal after the money has been paid outside.
- Contract lengths are 4, 6, 9 and 11 months.

**Joining a company**
- Each company gets one reusable invite link. It never expires. It replaces typing a company code.
- Making a new link stops the old one.
- I keep both ways in: the reusable link and invitations by email, with resend and cancel.
- Existing users join straight from the link. New people create their account first.
- Members can leave a company. The admin can remove a member.
- The admin can also suspend and reactivate a member. Suspending blocks that person's whole Anandüm sign-in, not just the company.

**Invitations**
- The list shows who it was invited as (User or Family member), when it was sent, when it expires and the status.
- An invitation expires 14 days after it was sent. After that it shows Expired and I can resend it.
- An invitation can carry a personal message.
- Statuses are Pending, Accepted, Expired and Cancelled.
- I'm not tracking whether an invitation email was opened.

**Tokens and reports**
- The admin allocates tokens from the company balance to members. The pick list only has people in their own company, tagged Seafarer, Family member or Individual.
- If the balance runs out, the admin asks Anandüm for more. Super admin fulfils or declines the request.
- Reports download as PDF.
- Any wellbeing figure from fewer than 10 people is hidden.

## What I haven't decided or built

- Automatic renewal. For now super admin renews a company by changing its start date.
- A member phone number. The app doesn't store one, so the member drawer returns none.
- The family members covered figure on the plan builder. I haven't given a rule for it, so the quote uses a placeholder of 2.4 family members per seafarer covered until I do.
- Work-rest compliance is a simple daily check (at least 10 hours rest, at most 14 hours work), not the full weekly rule. Concerns are matched from words in check-in text.

## Screens and calls

All paths start with `/company/admin` and use the admin's own sign-in.

### Overview

| On screen | Call |
|---|---|
| Whole tab, with `range` for the date range | `GET /overview` |

### Users

| On screen | Call |
|---|---|
| Cards, table, search, member type filter | `GET /users` |
| Member drawer | `GET /users/:id` |
| Suspend a member | `POST /users/:id/suspend` |
| Reactivate a member | `POST /users/:id/reactivate` |
| Remove a member | `DELETE /users/:id` |

### Reports

| On screen | Call |
|---|---|
| Insights and performance summary | `GET /reports` |
| Download report (PDF) | `GET /reports/download` |
| Report history | `GET /reports/history` |
| View or download a past month | `GET /reports/:period`, `GET /reports/:period/download` |

### Token Management

| On screen | Call |
|---|---|
| Three cards | `GET /tokens` |
| Allocation history and export | `GET /tokens/allocations`, `GET /tokens/allocations/export` |
| Allocation details | `GET /tokens/allocations/:id` |
| Allocate tokens | `POST /tokens/allocate` |
| Request additional tokens | `POST /tokens/requests`, `GET /tokens/requests` |

### Invite

| On screen | Call |
|---|---|
| Cards and table | `GET /invites` |
| Invitation drawer | `GET /invites/:id` |
| Send invitations | `POST /invites` |
| Resend | `POST /invites/:id/resend` |
| Cancel | `POST /invites/:id/cancel` |
| Copy or renew the invite link | `GET /invite-link`, `POST /invite-link/regenerate` |

### Company Plan

| On screen | Call |
|---|---|
| Company details, plan, coverage and benefits | `GET /plan` |
| Save profile | `PATCH /profile` |

### First sign-in

| Step | Call |
|---|---|
| Admin opens the link in the approval email after signing up | `POST /activate` with `token` |

## Keeping companies apart

- Every company admin call works out the company from the signed-in account. Nothing in the request can change which company it is.
- The member list, member drawer, token pick list, allocation history, suspend and remove only ever touch people in that company.
- Inviting an email only says "already a member" for people in the same company. It never reveals whether that email exists anywhere else on Anandüm.
- Another company's admin gets "not found" for my allocations, invitations and members, and a normal member gets "forbidden" on every admin screen.
