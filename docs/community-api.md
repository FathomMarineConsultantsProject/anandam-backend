# Community API

Backs the Community tab in the marketplace and the "Share an experience" flow in Figma. Three parts: the **Sea Lens photo contest** (entries, votes, leaderboard), **Celebrations on board** (send wishes), and **Stories** (short posts from ships and from home). Experiences, where a member posts a place they visited with photos, what it cost and a rating, already existed. Browsing them by place and by cost is new.

All calls need a signed-in member unless noted. Community paths start with `/api/community`. Experience paths start with `/api/experiences`. Errors look like `{ code, message }`. List calls return `{ rows, pagination }` unless noted.

## Page to call

| Figma screen | Call |
|---|---|
| Community tab, everything above the fold | `GET /community` |
| Contest header, countdown, prize | `GET /community/contest` |
| Leaderboard, live | `GET /community/contest/leaderboard` |
| The entries grid, category chips | `GET /community/contest/entries?category=` |
| Enter a photo (upload, name, title, category) | `POST /community/uploads/url`, browser PUT, then `POST /community/contest/entries` |
| Vote with the heart | `POST /community/contest/entries/:id/vote` and `DELETE` to take it back |
| Celebrations on board, Send wishes | `GET /community/celebrations`, `POST /community/celebrations/:id/wish` |
| Stories to share, Read story | `GET /community/stories`, `GET /community/stories/:id` |
| Share your story form | `GET /community/stories/options`, `POST /community/stories` |
| Story page: Share, Edit, Delete | `shareToken` in the story, `PATCH /community/stories/:id`, `DELETE /community/stories/:id` |
| Share an experience, browse by place and cost | `GET /experiences`, `GET /experiences/places` |

## Home

`GET /community` returns `contest` (the current contest with its top three leaderboard rows, or `null`), `celebrations`, the six newest `stories` this member can see, and `membership` (`crew` and `family`, true when the member has one, so the form can disable "My Crew" or "My family").

## Photo contest

`GET /community/contest`

Returns the current contest: `id`, `title`, `subtitle`, `prize`, `rules`, `categories`, `state` (`UPCOMING`, `OPEN` or `CLOSED`), `closesAt`, `countdown` (`days`, `hours`, `minutes`, `seconds`, or `null` once closed), `secondsLeft`, `votesPerUser`, `entriesPerUser`, `myVotes` (`used`, `remaining`) and `leaderboard`. `404 NO_CONTEST` when none exists.

Default categories: Light on the water, Life on board, Ports at night, Home and family, Other.

`GET /community/contest/leaderboard?limit=3` returns `{ leaderboard: [{ rank, entryId, title, author: { name }, photoUrl, votesCount }] }`. Ties go to the earlier entry.

`GET /community/contest/entries?category=&sort=votes|recent&page=&limit=` returns the grid. Each row has `id`, `title`, `category`, `photoUrl`, `author.name`, `votesCount`, `votedByMe`, `isMine`. `category=All` or empty means all. `limit` defaults to 12.

`GET /community/contest/entries/mine` lists the member's own entries.

### Enter a photo

1. `POST /community/uploads/url` with `{ "purpose": "ENTRY", "fileName", "contentType", "sizeBytes" }`. JPG, PNG or WebP up to 10 MB. Returns `{ pathname, uploadUrl, maxBytes, expiresAt }`.
2. The browser sends the file with `PUT` to `uploadUrl`, with the same `Content-Type`.
3. `POST /community/contest/entries` with `{ "authorName", "title", "category", "photoPathname", "allowInstagram" }`. `authorName` falls back to the account name. `allowInstagram` records the permission from the small print under the form. Returns `201 { entry }`.

Errors: `CONTEST_CLOSED` (409), `INVALID_CATEGORY`, `TITLE_REQUIRED`, `NAME_REQUIRED`, `LIMIT_REACHED` (409, 3 entries each), `NOT_YOURS` (403, the photo was not uploaded by this member), `UPLOAD_NOT_FOUND` (404), `IMAGE_INVALID`, `STORAGE_UNAVAILABLE` (503).

`DELETE /community/contest/entries/:id` removes the member's own entry.

### Votes

`POST /community/contest/entries/:id/vote` returns `{ votesCount, votedByMe, remaining }`. Each member has 3 votes per contest, one per photo. Voting twice for the same photo counts once. `DELETE` on the same path takes the vote back.

Errors: `OWN_ENTRY` (403), `VOTE_LIMIT` (409), `CONTEST_CLOSED` (409), `404` for a removed entry.

`GET /community/contest/votes/mine` returns `{ limit, used, remaining, entryIds }`.

## Celebrations

`GET /community/celebrations` returns `{ celebrations }` ordered by the nearest date: `id`, `title`, `kind`, `accent`, `date`, `daysAway`, `wishesCount`, `wishedByMe`. A celebration with no year repeats every year. One with a year shows until that day passes.

`POST /community/celebrations/:id/wish` with an optional `{ "message" }` (200 characters). One wish per member per occasion. Sending again updates the message. Returns `{ wishesCount, wishedByMe }`. `DELETE` on the same path withdraws it.

Christmas on board (25 Dec) and Day of the Seafarer (25 Jun) exist from the start.

## Stories

`GET /community/stories/options` returns `topics`, `audiences` and `limits`. Topics are suggestions, a custom topic is accepted ("Other" in the form).

`GET /community/stories?topic=&search=&audience=&page=&limit=` lists stories the member may read, newest first, `limit` default 9. Rows have `id`, `title`, `topic`, `excerpt`, `photoUrl`, `audience`, `anonymous`, `author.name`, `readMinutes`, `likesCount`, `likedByMe`, `isMine`, `createdAt`. The full `body` comes from `GET /community/stories/:id`.

`POST /community/stories`

```
{ "authorName": "Ravi Shetty", "title": "...", "story": "...", "topic": "What I miss most",
  "audience": "EVERYONE", "anonymous": false, "photoPathname": "..." }
```

`audience` is `EVERYONE`, `MY_CREW` or `MY_FAMILY`. Crew means the author's company, family means the author's family group, fixed when the story is posted. `NO_CREW` or `NO_FAMILY` (422) when the member has none. A story needs a title, a topic and at least 20 characters. The photo is optional, uploaded with `purpose: "STORY"` (5 MB) the same way as a contest photo. Returns `201 { story }` with `body` and, for the author, `shareToken`.

With `anonymous: true` everyone else sees the author as "Anonymous" and no author id. The author still sees their own name in `authorName`.

Other calls:

- `GET /community/stories/mine`
- `PATCH /community/stories/:id` changes any of the fields above, author only. `photoPathname: null` removes the photo.
- `DELETE /community/stories/:id`, author only.
- `POST /community/stories/:id/like` toggles a like and returns `{ likesCount, likedByMe }`.
- `GET /community/stories/shared/:token` needs no sign-in and only opens stories whose audience is `EVERYONE`. Use it for the Share button.

Stories outside the member's audience answer `404`, so their existence is not revealed.

## Experiences by place and cost

`GET /experiences` takes these new filters next to `search`, `page` and `limit`:

| Query | Meaning |
|---|---|
| `city` | exact city, any case |
| `place` | part of the place name |
| `minAmount`, `maxAmount` | cost range |
| `currency` | three letter code, for example `INR`. Use it with a cost range so amounts compare |
| `visitType` | `DAY_VISIT` or `OVERNIGHT_STAY` |
| `sort` | `recent` (default), `cost_low`, `cost_high`, `rating` |

`GET /experiences/places?search=` returns `{ places }`, one row per city and currency: `city`, `currency`, `experiences`, `averageCost`, `lowestCost`, `highestCost`, `averageRating`. Use it for the "by place" view.

## Super admin

Behind the `SUPER_ADMIN` role, under `/api/community/admin`.

| Call | Does |
|---|---|
| `GET /contests` | all contests with entry and vote counts |
| `POST /contests` | `title`, `closesAt` needed. Optional `subtitle`, `prize`, `rules`, `categories`, `startsAt`, `votesPerUser`, `entriesPerUser` |
| `PATCH /contests/:id` | change any field. `status` is `ACTIVE`, `CLOSED` or `DRAFT` |
| `GET /contests/:id/entries` | every entry, including removed ones |
| `PATCH /entries/:id` | `{ "status": "REMOVED" }` hides an entry and its votes, `ACTIVE` brings it back |
| `GET /celebrations`, `POST /celebrations` | `title`, `month`, `day` needed. Optional `year`, `kind`, `accent` |
| `PATCH /celebrations/:id`, `DELETE /celebrations/:id` | edit, switch off with `active: false`, or delete |

The page shows the contest with the latest closing date that is `ACTIVE`. Create the next contest here once the current one ends.

## Defaults used where Figma did not say

- Each member gets 3 votes and 3 entries per contest. Both can be changed per contest.
- Members cannot vote for their own photo.
- Contest photos up to 10 MB, story photos up to 5 MB.
- A wish is one per member per celebration per year.

## What changed in the project

- New tables: `CommunityStory`, `CommunityContest`, `CommunityContestEntry`, `CommunityContestVote`, `CommunityCelebration`, `CommunityWish`.
- New files: `community.route.ts`, `community.controller.ts`, `communityContest.controller.ts`, `communityAdmin.controller.ts`, `community.service.ts`.
- Changed: `experience.controller.ts` and `experience.route.ts` (filters and the places call), `index.ts` (route mounted).
- Photo uploads reuse the same blob store as the creator photos.
