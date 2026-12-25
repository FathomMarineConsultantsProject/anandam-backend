# Creators API

Creators are practitioners with a separate Creator category, such as fitness or fashion creators. A member invites a creator by email. The creator registers through the link, fills in a short profile and is published to the Creators tab in the Marketplace without a review step. It follows the "Creators user flow" in Figma.

Paths start with `/api/creators`. All calls need a signed-in account except the invite link lookup. Errors look like `{ code, message }`.

## The flow, step by step

| Figma step | Call |
|---|---|
| Marketplace, Creators tab, listing page | `GET /creators` and `GET /creators/categories` |
| Browse categories or search creators | `GET /creators?category=Fitness&q=yoga` |
| Select creator, creator profile page | `GET /creators/:slug` |
| Invite creators, open email popup | `GET /creators/invites/options` |
| Invitation type: single or multiple | `mode` in the preview and send calls |
| Select one of four email templates | `templates` from the options call |
| Preview and personalise | `POST /creators/invites/preview` |
| Send invitation, sent successfully | `POST /creators/invites` |
| Creator clicks Join Anandüm, registration page | `GET /creators/invites/token/:token`, then the normal sign up |
| Register as Practitioner, Creator type | `POST /auth/register` with `accountType: "PRACTITIONER"` and the `ref` from the link |
| Personal information, category, bio, links | `PATCH /creators/me` |
| Upload profile picture | the existing practitioner upload calls |
| Complete onboarding, published automatically | `POST /creators/me/publish` |
| Manage creator profile | `GET /creators/me`, `PATCH /creators/me`, `POST /creators/me/visibility` |

## Inviting creators

Any signed-in member can send creator invitations. Bulk sends and single sends use the same call.

### Options

`GET /creators/invites/options`

Returns the four `templates` (`key`, `name`, `subject`, `paragraphs`), the default email `imageUrl`, `limits` (`bulkMax` 50, `noteMax` 1000, `perDay` 100, `expiryDays` 14), the `linkBase` the invite links use and `emailConfigured`.

Template keys: `welcome`, `collaboration`, `community`, `short`.

### Preview

`POST /creators/invites/preview`

```json
{
  "templateKey": "welcome",
  "mode": "BULK",
  "note": "Loved your last reel.",
  "recipients": [
    { "email": "hello@fitwithpriya.com" },
    { "email": "maya@gmail.com", "name": "Maya Rao" }
  ]
}
```

Returns one preview per recipient: `email`, `name`, `nameSource`, `subject`, `greeting` and `paragraphs`. Every recipient gets the same body and their own greeting.

The greeting name comes from, in order:

1. the `name` sent with the address (`nameSource: "ENTERED"`)
2. the brand in the email domain, so `hello@fitwithpriya.com` gives "Fitwithpriya", and `team@mail.zenbrand.co.in` gives "Zenbrand"
3. the part before the `@` for free mail providers, so `john.doe42@gmail.com` gives "John Doe"

Both of the last two are `nameSource: "EMAIL"`. The frontend can show the result and let the sender edit it before sending.

### Send

`POST /creators/invites`

The body is the same as the preview. `recipients` can also be a plain list of email addresses. `imageUrl` (https only) replaces the default email image.

- `mode` is optional. `SINGLE` needs exactly one address and `BULK` needs two or more.
- 1 to 50 addresses per call. Repeated addresses are sent once.
- Each person gets their own email, so recipients never see each other.
- The reply is `201` with `total`, `sent`, `notSent`, `skipped` and a `results` row per address.

Result statuses:

| Status | Meaning |
|---|---|
| `SENT` | the email went out |
| `NOT_SENT` | the invitation is saved but the email did not go out. The row has a `link` to share by hand, and the invitation can be resent |
| `ALREADY_INVITED` | the sender already has an open invitation for this address |
| `UNAVAILABLE` | the address can't be invited. The message is the same whatever the reason, so it does not reveal who has an account |

Errors: `INVALID_EMAIL`, `NO_RECIPIENTS`, `BULK_LIMIT`, `SELF_INVITE`, `SINGLE_ONLY`, `BULK_NEEDS_MANY`, `INVALID_MODE` (all 422), `TOO_MANY_INVITES` and `INVITATION_LIMIT` (429). An unknown `templateKey` is a 404.

### The sender's invitations

- `GET /creators/invites?page=&limit=` lists the sender's own creator invitations with `status` (`PENDING`, `ACCEPTED`, `EXPIRED`, `CANCELLED`), `sentOn`, `opened` and `acceptedAt`, plus `stats`.
- `POST /creators/invites/:id/resend` sends it again and extends the expiry. A second resend inside a minute answers `JUST_SENT` (429).
- `POST /creators/invites/:id/cancel` cancels an open invitation.

### The invite link

The email button opens `{linkBase}/signup?ref={token}&as=creator`.

`GET /creators/invites/token/:token` needs no sign in. It returns `valid`, `status`, `name`, `email`, `invitedBy`, `accountType: "PRACTITIONER"` and `creator: true`, so the registration page can fill in the name and email and preselect Practitioner with the Creator type. An unknown token is a 404.

Registration is the normal `POST /auth/register` with `accountType: "PRACTITIONER"` and `ref` set to the token. When the account is created the invitation is marked accepted and the profile is flagged as a creator. Registering as a member with the same link does not make a creator.

## Creator onboarding

These calls are for a signed-in creator. Any other account gets `NOT_A_CREATOR` (403).

`GET /creators/me` returns the `record`, the list of `missing` fields, `ready` and the category list.

`PATCH /creators/me` saves any of these, in any order:

| Field | Rule |
|---|---|
| `fullName` | 2 to 100 characters |
| `location` | up to 120 characters |
| `languages` | up to 10 entries |
| `creatorCategory` | one of the categories below, any letter case |
| `shortBio` | up to 300 characters |
| `about` | up to 3000 characters |
| `expertise` | up to 10 entries, repeats removed |
| `instagramUrl`, `youtubeUrl`, `facebookUrl`, `tiktokUrl`, `linkedinUrl`, `websiteUrl`, `portfolioUrl` | a web address. A missing scheme becomes `https://`. Anything else is `INVALID_LINK` (422) |

Categories: Fitness, Yoga, Fashion, Nutrition, Wellness, Mindfulness, Travel, Lifestyle, Food, Music, Photography, Education, Other.

The profile picture uses the existing calls: `POST /practitioner-onboarding/uploads/presign` and `/uploads/confirm` for a photo, or `PATCH /practitioner-onboarding/avatar` to pick an avatar.

`POST /creators/me/publish` publishes the profile. It needs `fullName`, `location`, `creatorCategory`, `shortBio`, at least one `expertise`, at least one link and a profile picture. If anything is missing it answers `PROFILE_INCOMPLETE` (422) with `missing`. Otherwise the profile is approved and visible straight away.

After publishing, `PATCH /creators/me` still works, but it cannot empty a required field. `POST /creators/me/visibility` with `{ "visible": false }` hides the profile from the Marketplace and `true` shows it again. A suspended creator can do neither (`PROFILE_SUSPENDED`).

The practitioner submit call (`/practitioner-onboarding/submit`) is blocked for creators with `USE_CREATOR_PUBLISH` (409), so a creator can't drop back into the review queue.

## The Creators tab

These need the same site access as the rest of the Marketplace.

- `GET /creators/categories` returns every category with the number of published creators.
- `GET /creators?q=&category=&page=&limit=` lists published creators, newest first, 12 per page by default. `q` matches name, bio, category, location and expertise tags. Cards carry `id`, `slug`, `name`, `category`, `shortBio`, `expertise`, `location`, `profileImageUrl`, `avatarMode` and `avatarId`.
- `GET /creators/:slug` returns the profile page: the card fields plus `about`, `languages`, `links` and `publishedAt`. A hidden, suspended or unfinished profile is a 404. No email or account details are included.

Creators never show in the practitioner marketplace and can't be booked or sent an enquiry.

## Defaults

The Figma flow and the meeting summary left these open, so each has a default. All of them can change.

- **Who can invite:** Any signed-in member. Super admin invitations are unchanged.
- **Templates:** Four predefined ones, kept in code. Copy can be swapped without a database change.
- **Email image:** One default image from `CREATOR_INVITE_IMAGE_URL`. A request can send its own https image.
- **Greeting:** The entered name, otherwise the brand or name taken from the email.
- **Expiry:** 14 days, set by `CREATOR_INVITE_DAYS`.
- **Limits:** 50 addresses per call and 100 invitations per day per sender.
- **Existing members:** Skipped without saying why.
- **Publishing:** Automatic once the required fields are filled, with no review. Super admin can still unpublish or suspend a profile.
- **Required to publish:** Name, location, category, short bio, expertise, one link and a profile picture.
- **Categories:** A fixed list of 13.
- **Profile type:** A creator is a Practitioner profile with `isCreator` set, so the existing practitioner screens keep working.
- **Invite link domain:** `INVITE_LINK_BASE_URL`, falling back to `FRONTEND_URL`. Setting it to the purchased domain changes every link with no code change.

## What changed in the project

- New columns on `PractitionerProfile`: `isCreator`, `creatorCategory`, `expertise`, `tiktokUrl`, `linkedinUrl`, `portfolioUrl`, `creatorPublishedAt`. New columns on `MarketplaceInvitation`: `templateKey`, `imageUrl`.- A new `/api/creators` route group.
- Creator invitations use the existing `MarketplaceInvitation` table with kind `CREATOR`. The tracking pixel now records opens for them too.
- Signing up with a creator invitation flags the new practitioner profile.
- The practitioner marketplace list, booking and enquiries skip creators.
- Super admin invitation lists are unchanged and do not show creator invitations.

## Not covered

- The custom domain. Invite links use whatever `INVITE_LINK_BASE_URL` or `FRONTEND_URL` is set to.
- Posting content. Creators have a profile only.
- A super admin screen for creators.
