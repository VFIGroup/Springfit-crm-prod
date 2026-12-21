# Profile photos

Everyone can add a photo of themselves. It shows wherever their initials showed before.

## Who can do what

- **Everyone** adds, changes or removes their own photo: click your name at the top right (Account),
  then **Add photo** / **Change photo** (or click the picture), check the preview, **Save photo**.
  **Remove** goes back to initials.
- **People who manage users** (`user.manage`, within their scope, not someone with more access) can
  remove someone else's photo from Admin → Users and roles → the person → **Remove photo**, for
  example one that isn't suitable. That is recorded in Activity logs ("user.update", `photo`). They
  can't set a photo for someone else.

## How it works

- **In the browser** (`frontend/src/lib/squarePhoto.js`): the chosen picture is cut to its middle
  square, shrunk to 320 × 320 px and saved as JPEG (a few tens of KB), with a white background for
  transparent pictures. Phones' "Take photo" and gallery both work (`accept="image/*"`).
- **On the server** (`backend/src/modules/user/profile-photo.service.js`): JPEG, PNG or WebP only
  (checked from the file's first bytes, not its name), 2 MB at most. Stored like visit photos
  (`services/file-storage.js`: the private S3 bucket in production, a folder locally) under
  `profile-photos/YYYY/MM/<uuid>.<ext>`. The user gets `photo { file, mime, at }`, which is never sent
  out with the user (`toJSON` hides it). A new photo is a new file; the old file stays in storage but
  is no longer used.
- **Showing them:** `GET /users/photos` gives everyone signed in `{ [userId]: link }` for every active
  person with a photo. Links are short-lived (about 20 minutes, the same within each 10 minutes, so
  the browser caches them). The screen fetches them again every 5 minutes, and at once when anyone's
  photo changes (`photos_changed` on the notification stream). A link that stops working falls back
  to initials.
- **Where they show:** `Avatar` (`frontend/src/components/ui/Avatar.jsx`) shows the photo when it is
  given a `userId` with a photo, otherwise initials. Staff avatars pass `userId` everywhere: the top
  bar, Account, Messages (`ChatAvatar`), lead owners (table, drawer, Future), transfers, teams,
  Distribution, the IVR desk, Users, Activity logs, the dashboard's team lists, field visits and
  Orbi's people cards. Leads and customers keep their initials.

## API

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/users/photos` | Everyone signed in | `{ photos: { [userId]: url } }` |
| POST | `/users/me/photo` | Everyone signed in | Raw image body (`image/jpeg`, `image/png`, `image/webp`) |
| DELETE | `/users/me/photo` | Everyone signed in | Remove your own photo |
| DELETE | `/users/:id/photo` | `user.manage` | Remove someone's photo (logged) |

## Tests

`backend/tests/profile-photo.test.js`: set, change and remove your own; colleagues get a link; the
file key never goes out with the user; non-pictures, empty and too-large files are refused; sales
staff can't remove someone else's photo, an admin can and it is logged; switched-off accounts are left
out of the links.

## Changes

- **2026-12-21**: First version: profile photos for everyone, removal by people who manage users.
