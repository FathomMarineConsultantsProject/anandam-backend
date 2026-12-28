# Creators API

Creators are practitioners with a separate Creator category, such as fitness or fashion creators. A member invites a creator by email. The creator registers through the link, fills in a short profile and is published to the Creators tab in the Marketplace without a review step. It follows the "Creators user flow" in Figma.

Paths start with `/api/creators`. All calls need a signed-in account except the invite link lookup. Errors look like `{ code, message }`.

The creator's own profile calls (`/creators/me/...`) are also available under `/api/practitioner-onboarding/creator/...` with the same behaviour, since a creator is a Practitioner.

## The flow, step by step

| Figma step | Call |
|---|---|
| Marketplace, Creators tab, listing page | `GET /creators` and `GET /creators/categories` |
| Browse categories or search creators | `GET /creators?category=Travel&q=coast` |
| Select creator, creator profile page | `GET /creators/:slug` |
| Invite creators, open email popup | `GET /creators/invites/options` |
| Invitation type: single or multiple | `mode` in the preview and send calls |
| Select one of four email templates | `templates` from the options call |
| Preview and personalise | `POST /creators/invites/preview` |
| Send invitation, sent successfully | `POST /creators/invites` |
| Creator clicks Join Anandüm, registration page | `GET /creators/invites/token/:token`, then the normal sign up |
| Register as Practitioner, Creator type | `POST /auth/register` with `accountType: "PRACTITIONER"` and the `ref` from the link |
| Step 1, basic details | `PATCH /creators/me` with name, phone, location, languages, about, and the profile photo upload |
| Step 2, creator details | `PATCH /creators/me` with category, title, expertise, experience |
| Step 3, online presence | `PATCH /creators/me` with social links, plus the featured content, gallery and achievements calls |
| Step 4, review and submit, published automatically | `GET /creators/me` to review, `POST /creators/me/submit` to publish |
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

These calls are for a signed-in creator. Any other account gets `NOT_A_CREATOR` (403). Every call below works under both `/api/creators/me` and `/api/practitioner-onboarding/creator`.

`GET /creators/me` returns the `record`, the list of `missing` fields, `ready`, `categories` and `options` (categories, experience ranges, featured content types and the limits). The record includes the account `email` and the private `phone`, which are never returned on the public profile.

### Steps 1 to 3: `PATCH /creators/me`

Saves any of these, in any order. Send only what changed.

| Field | Step | Rule |
|---|---|---|
| `fullName` | 1 | 2 to 100 characters |
| `phone` | 1 | 7 to 15 digits, may start with `+`. Private. `INVALID_PHONE` (422) otherwise |
| `location` | 1 | up to 120 characters |
| `languages` | 1 | up to 10 entries |
| `about` | 1 | up to 3000 characters. The card summary (`shortBio`) is taken from its first 300 characters |
| `creatorCategory` | 2 | one of the categories below, any letter case |
| `title` | 2 | up to 100 characters, for example "Travel Vlogger" |
| `expertise` | 2 | up to 10 entries, repeats removed |
| `experience` | 2 | optional. One of Less than 1 year, 1–3 years, 3–5 years, 5–10 years, 10+ years. An empty value clears it |
| `instagramUrl`, `youtubeUrl`, `facebookUrl`, `websiteUrl` (also `tiktokUrl`, `linkedinUrl`, `portfolioUrl`) | 3 | a web address. A missing scheme becomes `https://`. Anything else is `INVALID_LINK` (422) |
| `extraLinks` | 3 | up to 6 entries of `{ label, url }`, for example Vimeo. Replaces the whole list |

Categories: Travel, Photography & Filmmaking, Sailing, Fitness & Wellness, Dance, Music, Other.

The email is the account email and is not edited here.

### Featured content

Videos, articles or projects, up to 12.

- `POST /creators/me/featured` with `{ title, type, url, description? }`. `type` is VIDEO, ARTICLE, PODCAST, PROJECT or OTHER (any letter case). Returns 201 and the updated profile.
- `PATCH /creators/me/featured/:id` with any of those fields.
- `DELETE /creators/me/featured/:id`.

For YouTube links the item gets a `thumbnailUrl`. Other links have `thumbnailUrl: null`.

### Achievements

Up to 20, listed newest year first.

- `POST /creators/me/achievements` with `{ name, year, description? }`. `year` is between 1950 and this year.
- `PATCH /creators/me/achievements/:id`.
- `DELETE /creators/me/achievements/:id`.

### Photos

Photos upload straight to storage in three calls.

1. `POST /creators/me/uploads/url` with `{ kind, fileName, contentType, sizeBytes }`. `kind` is `PROFILE_IMAGE` (JPG, PNG or WebP, up to 5 MB) or `GALLERY` (up to 10 MB each, up to 12 photos). It returns `uploadUrl`, `pathname` and `method: "PUT"`.
2. The browser sends the file to `uploadUrl` with a PUT and the same `Content-Type`.
3. `POST /creators/me/uploads/confirm` with `{ kind, pathname }`. A profile photo replaces the old one. A gallery photo is added.

`DELETE /creators/me/gallery/:id` removes a gallery photo.

Errors: `INVALID_KIND`, `INVALID_FILE`, `UNSUPPORTED_TYPE` (415), `FILE_TOO_LARGE` (413), `LIMIT_REACHED` (409), `NOT_YOURS` (403), `UPLOAD_NOT_FOUND` (404), `STORAGE_UNAVAILABLE` (503).

An avatar can still be chosen with `PATCH /practitioner-onboarding/avatar` instead of a photo.

### Step 4: submit

`POST /creators/me/submit` (also `/publish`) publishes the profile. It needs `fullName`, `phone`, `location`, `languages`, `about`, `creatorCategory`, `title`, at least one `expertise` and a profile picture. Links, featured content, gallery and achievements are optional. If anything is missing it answers `PROFILE_INCOMPLETE` (422) with `missing`. Otherwise the profile is approved and visible straight away.

After publishing, `PATCH /creators/me` still works, but it cannot empty a required field. `POST /creators/me/visibility` with `{ "visible": false }` hides the profile from the Marketplace and `true` shows it again. A suspended creator can do neither (`PROFILE_SUSPENDED`).

The practitioner submit call (`/practitioner-onboarding/submit`) is blocked for creators with `USE_CREATOR_PUBLISH` (409), so a creator can't drop back into the review queue.

## The Creators tab

These need the same site access as the rest of the Marketplace.

- `GET /creators/categories` returns every category with the number of published creators.
- `GET /creators?q=&category=&page=&limit=` lists published creators, newest first, 12 per page by default. `q` matches name, title, bio, category, location and expertise tags. Cards carry `id`, `slug`, `name`, `category`, `title`, `shortBio`, `expertise`, `location`, `profileImageUrl`, `avatarMode` and `avatarId`.
- `GET /creators/:slug` returns the profile page: the card fields plus `about`, `languages`, `links`, `extraLinks`, `experience`, `featuredContent`, `gallery`, `achievements` and `publishedAt`. A hidden, suspended or unfinished profile is a 404. No email or account details are included.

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
- **Required to publish:** The fields marked required in the onboarding form. Step 3 is optional.
- **Categories:** A fixed list of 7.
- **Featured content types:** Video, Article, Podcast, Project and Other.
- **Experience ranges:** Less than 1 year, 1–3, 3–5, 5–10 and 10+ years.
- **Thumbnails:** Taken from YouTube links only.
- **Invitation email:** Four layouts, matching the four templates: minimal, bold, warm and professional.
- **Profile type:** A creator is a Practitioner profile with `isCreator` set, so the existing practitioner screens keep working.
- **Invite link domain:** `INVITE_LINK_BASE_URL`, falling back to `FRONTEND_URL`. Setting it to the purchased domain changes every link with no code change.

## What changed in the project

- New columns on `PractitionerProfile`: `isCreator`, `creatorCategory`, `expertise`, `tiktokUrl`, `linkedinUrl`, `portfolioUrl`, `creatorPublishedAt`. New columns on `MarketplaceInvitation`: `templateKey`, `imageUrl`.
- Further `PractitionerProfile` columns for the onboarding form: `creatorPhone`, `experienceRange`, `extraLinks`. The title uses the existing `professionalTitle`. New tables: `CreatorFeaturedContent`, `CreatorGalleryImage`, `CreatorAchievement`.
- A new `/api/creators` route group.
- Creator invitations use the existing `MarketplaceInvitation` table with kind `CREATOR`. The tracking pixel now records opens for them too.
- Signing up with a creator invitation flags the new practitioner profile.
- The practitioner marketplace list, booking and enquiries skip creators.
- Super admin invitation lists are unchanged and do not show creator invitations.

## Not covered

- The custom domain. Invite links use whatever `INVITE_LINK_BASE_URL` or `FRONTEND_URL` is set to.
- Posting content. Creators have a profile only.
- A super admin screen for creators.
