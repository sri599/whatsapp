# WhatsApp Integration API

Node.js, Express, and MongoDB backend for a multi-user WhatsApp Cloud API inbox.
Use HTTPS in production. All `/api` endpoints except login require a bearer
session token; Meta alone calls the webhook endpoints.

## Base URL and request conventions

Replace `<base-url>` with the deployed HTTPS origin (for example,
`https://your-service.example.com`). Local development commonly uses
`http://localhost:3000`.

- API paths are case-sensitive. Requests use JSON unless an endpoint says
  `multipart/form-data`.
- Successful API responses generally use `{ "success": true, "data": ... }`.
  Logout returns `{ "success": true }`. Errors generally use
  `{ "success": false, "message": "..." }`.
- Send a login token on protected requests as
  `Authorization: Bearer <token>`.
- Dates are ISO-8601 JSON strings; MongoDB document IDs are ObjectId strings.
- Phone numbers must contain 6-20 digits, including the country calling code,
  with no `+`, spaces, or punctuation (example: `15551234567`). Meta may
  enforce additional recipient rules.

| HTTP status | Meaning |
|---|---|
| `400` | Invalid/missing input, malformed resource ID, unsupported file, or request too large. |
| `401` | Missing/expired/invalid login token, invalid credentials, or invalid webhook signature. |
| `403` | Insufficient role/permission, or webhook verification failed. |
| `404` | Unknown route, conversation, user, or WhatsApp settings. |
| `409` | Duplicate email, phone-number ID, or saved contact number, or an attempt that would leave no active superadmin. |
| `207` | Bulk send had a mixture of successes and failures; inspect each result. |
| `502` | Meta rejected a send, or all bulk sends failed. |
| `503` | Firebase Admin credentials are not configured when enabling push on a device. |
| `500` | Unexpected backend/database error. Internal details are not returned. |

## Setup

1. Use Node.js 20.19 or newer and install dependencies with `npm install`.
2. Copy `.env.example` to `.env` and set `MONGODB_URI`, `ADMIN_EMAIL`,
   `ADMIN_PASSWORD`, and a private `APP_ENCRYPTION_KEY` of at least 32
   characters.
3. Start with `npm run dev`. The first run creates the superadmin from the
   bootstrap email/password. Changing those environment values does not reset
   an existing account's password.
4. Sign in, then add WhatsApp Cloud API settings using the settings endpoint.

Set `REDIS_URL` in production to enable the shared Redis cache. Cached Meta
configuration records retain their encrypted secrets; secrets are decrypted
only in the application. Cache entries expire after 30 seconds and are
invalidated when configuration changes. If Redis is unavailable, the API logs
the cache failure and reads from MongoDB. `MONGODB_MAX_POOL_SIZE` and
`MONGODB_MIN_POOL_SIZE` optionally tune the MongoDB connection pool (defaults:
100 and 5). Deploy multiple API instances behind a load balancer and size the
MongoDB pool/Redis service for the combined instance count.

The API allows cross-origin browser requests from any origin and handles
preflight `OPTIONS` requests. It permits the `Authorization` and `Content-Type`
headers and does not enable cookie credentials. Protected endpoints still
require a bearer token. Do not use cookie-based authentication with this
wildcard CORS policy.

The encryption key protects access tokens, app secrets, and webhook verify
tokens in MongoDB. Back it up securely and keep it stable: losing it makes
stored Meta credentials unreadable. Never send these credentials to a mobile
client except when entering them directly into this backend's authenticated
settings endpoint.

## Roles and sessions

| Role | Permissions |
|---|---|
| `staff` | Work in the assigned admin's shared inbox and WhatsApp integration. Customer phone numbers and WhatsApp IDs are hidden by default. A staff account with phone visibility disabled sends from conversation IDs rather than raw numbers. |
| `admin` | Manage their own staff, shared inbox, and WhatsApp integration. Admins can toggle `canViewCustomerPhone` separately for each staff account they manage. |
| `superadmin` | Global access: manage admins and staff, all inboxes and WhatsApp configurations, and staff phone-visibility settings across teams. The bootstrap account becomes superadmin. |

There is no public signup. A superadmin creates admins or staff; an admin can
create and manage only their own staff. A staff account is assigned to one
admin, and staff members on the same team share that admin's inbox and
WhatsApp configuration. Superadmins can assign staff to any active admin.
The superadmin must provide an active admin's `adminId` when creating staff.
During startup, the bootstrap account becomes `superadmin`, legacy `user`
accounts become staff, and existing inbox/config records are retained. Staff
whose `adminId` is missing or does not identify an admin are left unmapped;
the server logs their count. A superadmin must assign those staff to an active
admin before they regain team access. Staff phone visibility defaults to off.
Passwords require at least 10 characters and are hashed before storage. Login
returns an opaque session token; send it as `Authorization: Bearer <token>`.
Sessions last seven days. Logging out, deactivating an account, or resetting
its password invalidates its sessions. Keep the token in secure device
storage (for example, Keychain/Keystore via a Flutter secure-storage package),
not source code or ordinary preferences. The backend does not use JWTs or
provide token refresh; sign in again after expiry.

## Firebase push notifications

The backend sends push notifications through Firebase Cloud Messaging (FCM).
All authenticated roles can register their own Android/iOS device tokens.
Notification preference is **per device**: changing one device does not change
the other devices registered to that account.

Configure `FIREBASE_SERVICE_ACCOUNT_JSON` as a server-side environment secret
containing the Firebase service-account JSON with Firebase Cloud Messaging
permissions for the same Firebase project configured in the Android/iOS
client apps. Never put this service-account key in Flutter, source control,
logs, or API responses. The server can start without this secret; it logs that
push delivery is disabled. Registering a device with `enabled: true` or
enabling a device returns `503` until valid credentials are configured.
Disabling or deleting a device remains available without Firebase credentials.

#### Configure Firebase on the backend

1. Create or select the Firebase project used by the mobile apps and enable
   Firebase Cloud Messaging for it.
2. Create a Firebase service-account key with permission to send FCM messages.
   Store the complete JSON document as the deployment secret
   `FIREBASE_SERVICE_ACCOUNT_JSON`; do not commit it or put it in a client app.
   The JSON must include `project_id`, `client_email`, and `private_key`.
3. Restart/redeploy the backend after setting the secret. The server initializes
   Firebase Admin during startup. If the variable is absent, the server starts
   with push disabled. If it contains malformed JSON or is missing required
   fields, server startup fails rather than silently accepting the bad value.
4. Configure each Android/iOS app with Firebase client configuration for the
   same Firebase project. The client configuration is not the Admin
   service-account key.

### Device endpoints

`GET /api/notifications/devices` lists the authenticated user's devices:

```json
{
  "success": true,
  "data": [
    {
      "_id": "665000000000000000000021",
      "platform": "android",
      "enabled": true,
      "lastRegisteredAt": "2026-01-15T10:20:30.000Z",
      "createdAt": "2026-01-15T10:20:30.000Z",
      "updatedAt": "2026-01-15T10:20:30.000Z"
    }
  ]
}
```

The FCM token is intentionally not returned by the list endpoint or in the
registration response.

`POST /api/notifications/devices` registers or updates the current device:

```json
{
  "token": "<FCM device token>",
  "platform": "android",
  "enabled": true
}
```

Send `Authorization: Bearer <session-token>` and `Content-Type: application/json`.
Example response:

```json
{
  "success": true,
  "data": {
    "_id": "665000000000000000000021",
    "platform": "android",
    "enabled": true,
    "lastRegisteredAt": "2026-01-15T10:20:30.000Z",
    "createdAt": "2026-01-15T10:20:30.000Z",
    "updatedAt": "2026-01-15T10:20:30.000Z"
  }
}
```

`platform` must be `android` or `ios`, `enabled` must be a boolean, and `token`
must be a non-empty FCM token no longer than 4096 characters. This operation
is idempotent for a token; registering a token while signed in as a different
user transfers that device registration to the authenticated user. Success
returns `201` with the device's public fields (`_id`, `platform`, `enabled`,
`lastRegisteredAt`, `createdAt`, and `updatedAt`).

`PATCH /api/notifications/devices/:deviceId` requires exactly
`{ "enabled": true }` or `{ "enabled": false }` and returns the updated public
device object in `data`. `DELETE /api/notifications/devices/:deviceId` removes
the registration and returns `{ "success": true }`. Both operations are
limited to the authenticated user's devices; an unknown or other user's
device returns `404`.

Device endpoint errors:

| Status | Meaning |
|---|---|
| `400` | Invalid token, platform, request body, or enabled value. |
| `401` | Missing, invalid, or expired session token. |
| `404` | The device does not exist or is not owned by the authenticated user. |
| `503` | Firebase is not configured and the request attempts to enable push. |

Disabling and deleting a device do not require Firebase credentials. The API
does not return device tokens in list or mutation responses; retain the
returned device `_id` if the client needs to update or remove that registration.

### Push message format

The backend sends both an FCM `notification` object (generic `title` and
`body`) and a `data` object. `data.type` identifies the event; additional
values are identifiers or event details. FCM data values are strings, including
counts and booleans. For example:

```json
{
  "notification": {
    "title": "New WhatsApp message",
    "body": "You received a new WhatsApp message."
  },
  "data": {
    "type": "incoming_message",
    "conversationId": "665000000000000000000012",
    "messageId": "wamid.example"
  }
}
```

The server sets high Android notification priority, uses Android channel
`whatsapp_messages`, and requests the default iOS notification sound. Do not
rely on notification delivery as a source of truth; fetch current state from
the authenticated API after opening a push.

### Notification events and recipients

Only devices with `enabled: true` receive pushes. Events are sent after the
underlying operation/message is persisted:

| FCM `data.type` | Trigger | Recipients |
|---|---|---|
| `incoming_message` | A new inbound WhatsApp message is stored. Meta webhook retries of an already stored message do not generate another push. | Active team admin/staff and all active superadmins. |
| `outbound_delivery_failed` | Meta reports an outgoing message as failed. Duplicate failed-status callbacks do not generate another push. | Active team admin/staff and all active superadmins. |
| `conversation_status_changed` | A conversation changes between open and closed. | Other active team members and active superadmins; the user who changed it is excluded. |
| `user_account_changed` | An admin/staff account is created or updated. | Related active team members and active superadmins; the actor and changed account are excluded. |
| `whatsapp_settings_changed` | Team WhatsApp settings are saved or deactivated. | Other active team members and active superadmins; the actor is excluded. |
| `outbound_send_result` | A single or bulk send completes or fails. Bulk sends produce one summary push. | The user who initiated the send, on that user's enabled devices. |

Event-specific `data` keys:

| `data.type` | Additional data keys |
|---|---|
| `incoming_message` | `conversationId`, `messageId` (WhatsApp message ID) |
| `outbound_delivery_failed` | `conversationId`, `messageId` (stored message ID) |
| `conversation_status_changed` | `conversationId`, `status` (`open` or `closed`) |
| `user_account_changed` | `targetUserId`, `action` |
| `whatsapp_settings_changed` | `ownerId`; `active` may be present when settings are deactivated |
| `outbound_send_result` | `conversationId` and `messageId` for a single send when available; `sent` and `failed` counts |

Team events are scoped to the WhatsApp account owner and its staff; active
superadmins receive team events globally. Push title/body text is generic and
does not contain customer phone numbers or message contents. FCM `data` may
include identifiers such as `conversationId` and `messageId`; fetch the
conversation/messages through the authenticated API after a tap. Push
delivery is best-effort: a Firebase outage does not roll back a message or
fail a Meta webhook. Delivery errors are logged without logging tokens, and
invalid FCM tokens are removed.

## Endpoints

### Endpoint index

| Method and path | Access | Purpose |
|---|---|---|
| `GET /`, `GET /health`, `GET /ready` | Public | Liveness, process health, and MongoDB readiness |
| `POST /api/auth/login` | Public | Create a session and return the user role |
| `GET /api/auth/me`, `POST /api/auth/logout` | Authenticated | Read the current user or end the session |
| `GET /api/admin/users` | Admin/superadmin | List the admin's staff or all users |
| `POST /api/admin/users` | Admin/superadmin | Create staff; superadmins may also create admins |
| `PATCH /api/admin/users/:userId` | Admin/superadmin | Update users; set staff phone visibility |
| `GET /api/admin/exports` | Admin/superadmin | Stream a CSV report for a selected team/member |
| `GET /api/settings/whatsapp` | Authenticated | Read the team's public WhatsApp config |
| `PUT /api/settings/whatsapp`, `DELETE /api/settings/whatsapp` | Admin/superadmin | Save or deactivate a team's config |
| `GET /api/notifications/devices` | Authenticated | List the caller's registered push devices |
| `POST /api/notifications/devices` | Authenticated | Register or update a device's FCM token and preference |
| `PATCH /api/notifications/devices/:deviceId` | Authenticated | Enable or disable push notifications on one owned device |
| `DELETE /api/notifications/devices/:deviceId` | Authenticated | Unregister one owned device |
| `GET /api/contacts` | Authenticated | List/search contacts with cursor pagination |
| `GET /api/saved-contacts` | Authenticated | List saved contacts; superadmins may filter by user |
| `POST /api/saved-contacts` | Authenticated | Save a contact for yourself or (superadmins only) another user |
| `PATCH /api/saved-contacts/:contactId` | Authenticated | Edit your contact or any contact as a superadmin |
| `DELETE /api/saved-contacts/:contactId` | Authenticated | Delete your contact or any contact as a superadmin |
| `GET /api/conversations` | Authenticated | List conversations with cursor pagination |
| `GET /api/conversations/:conversationId/messages` | Authenticated | Read a conversation's messages |
| `PATCH /api/conversations/:conversationId` | Authenticated | Open or close a conversation |
| `POST /api/whatsapp/send` | Authenticated | Send text or media to a number or conversation |
| `POST /api/whatsapp/send/bulk` | Authenticated | Bulk-send by phone numbers or conversation IDs |
| `GET /webhook/whatsapp`, `POST /webhook/whatsapp` | Meta | Verify the callback and receive messages/statuses |

### Service status

#### `GET /`

Public liveness response:
`{ "success": true, "message": "WhatsApp Integration API is running" }`.

#### `GET /health`

Public process-health response includes `success`, `service`, `status`, and
`timestamp`. It only confirms that the HTTP process is responding; it does not
check MongoDB connectivity or Meta credentials.

#### `GET /ready`

Deployment readiness check. Returns `200` when MongoDB is connected and `503`
when it is not. Redis is optional because the API falls back to MongoDB.

### Authentication and account management

#### `POST /api/auth/login`

Public. Content-Type: `application/json`.

```json
{ "email": "agent@example.com", "password": "a-long-password" }
```

Returns `{ "success": true, "data": { "token": "...", "expiresAt": "...",
"user": { "id": "...", "name": "...", "email": "...", "role": "staff",
"isActive": true } } }`. Invalid credentials and inactive accounts both return
`401` with the same message.

#### `GET /api/auth/me`

Requires authentication. Returns the current account in `data` with `id`,
`name`, `email`, `role`, `adminId`, `canViewCustomerPhone`, and `isActive`.

#### `POST /api/auth/logout`

Requires authentication. Deletes the current session and returns
`{ "success": true }`.

#### `GET /api/admin/users`

Admin and superadmin only. Admins receive their own staff; superadmins receive
all users. Results are ordered newest first, with `limit` defaulting to 50 and
maximum 100. The response includes `nextCursor` (or `null`); pass it as `after`
to continue. Keep filters and limit unchanged between pages. Optional
`role=admin|staff` filters roles. Superadmins may pass `adminId=<admin-id>` to
list that admin's staff; this filter does not include the admin record itself.
A summary includes `id`, `name`, `email`, `role`, `adminId`,
`canViewCustomerPhone`, and `isActive`; it never includes password hashes.
Invalid limit, role, cursor, or admin ID returns `400`; an unknown admin ID
returns `404`.

#### `POST /api/admin/users`

Admin and superadmin only. Creates an account and returns HTTP `201` with the
user summary.
Required fields: non-empty `name`, valid-looking `email`, and `password` of at
least 10 characters. Admins can create staff only; `role` defaults to `staff`.
Superadmins can create `admin` (default) or `staff`; when creating staff,
`adminId` is required and must identify an active admin. Staff cannot belong
directly to a superadmin. Email is trimmed and case-insensitive. Duplicate
email returns `409`.

#### `PATCH /api/admin/users/:userId`

Admin and superadmin only. Send one or more of `name`, `isActive`, `password`,
and `canViewCustomerPhone`. An admin can update only staff they manage; a
superadmin can update any account. Only superadmins can change `role` or
reassign a staff member using `adminId`. Roles are `admin` and `staff`; the
superadmin role cannot be assigned through this endpoint.
`canViewCustomerPhone` is a boolean staff-only setting. Password must be at
least 10 characters; `isActive` must be a JSON boolean. Password changes,
role changes, and deactivation invalidate the user's sessions. Deactivation
also disables a WhatsApp integration owned by that account. The last active
superadmin cannot be deactivated. Returns the updated user summary. When
changing a user to `staff`, a superadmin must provide an active admin's
`adminId`; changing a staff member's admin assignment also requires
`adminId`. An admin cannot change roles or reassign staff.

### WhatsApp configuration

#### `GET /api/settings/whatsapp`

Requires authentication. Staff receive their admin's shared config; admins
receive their own config. A superadmin may pass `?userId=<id>` to view one
account's/team's config; without that parameter a superadmin receives all
configs, each including its `ownerId`. Only non-secret identifiers,
`isActive`, `credentialsConfigured`, and `updatedAt` are returned. Secret
values are never returned.

#### `PUT /api/settings/whatsapp`

Requires authentication and JSON. Admins create/update their own team's config.
Staff cannot modify the shared configuration. A superadmin may include
`userId` to manage an account/team's config.
Required fields are strings:

```json
{
  "appId": "meta-app-id",
  "appSecret": "meta-app-secret",
  "accessToken": "whatsapp-cloud-api-token",
  "verifyToken": "webhook-verification-token",
  "businessAccountId": "whatsapp-business-account-id",
  "phoneNumberId": "whatsapp-phone-number-id",
  "graphApiVersion": "v23.0"
}
```

When updating an existing config, `accessToken`, `appSecret`, and `verifyToken`
may be omitted to keep their saved values. All non-secret fields remain
required. `graphApiVersion` accepts a version such as `v23.0` or `23.0`.
`isActive` may optionally be set to a boolean; it defaults to `true` on every
save unless explicitly provided. A phone-number ID must be unique across
accounts. Response data contains public config fields and
`credentialsConfigured: true`, never secret values.

#### `DELETE /api/settings/whatsapp`

Requires authentication. An admin deactivates their team's integration. Staff
cannot modify the shared configuration. A superadmin may include `userId` in
the JSON body to deactivate an account/team's integration. Existing settings
are retained and can be reactivated with PUT. Returns the public configuration.

### Inbox

All inbox endpoints require authentication. Staff and admins see records for
their team; superadmins see all records. For staff with
`canViewCustomerPhone: false`, contact responses set both `phoneNumber` and
`whatsappUserId` to `null`; search does not match phone numbers. Admins and
superadmins can see those fields. The contact and conversation list endpoints
do not currently accept a team/user filter for superadmins; they return the
global result set and paginate it.

#### `GET /api/contacts?search=<text>&limit=50&after=<cursor>`

Returns contacts, most recently updated first, in `data` (50 by default, up to
100). Optional `search` is a case-insensitive substring match against `name`,
`profileName`, and, when visible to the caller, `phoneNumber`. Pass the
returned `nextCursor` as `after` to fetch the next page; it is `null` when
there is no next page. Search text is limited to 100 characters; longer
searches return `400`.

#### Saved contacts

Saved contacts are the user's address-book entries and are separate from
WhatsApp customer contacts returned by `GET /api/contacts`.

`GET /api/saved-contacts?limit=50&after=<cursor>` returns the authenticated
admin or staff member's own contacts. A superadmin sees all users' saved
contacts; add `userId=<user-id>` to filter to one user. Results are sorted by
most recently updated first, with `limit` from 1 to 100 and `nextCursor` at
the response envelope level. Admins and staff cannot view another user's
address-book records through this endpoint. `userId` must be a MongoDB
ObjectId; an invalid ID returns `400`, and a non-superadmin requesting another
user's ID returns `403`.

`POST /api/saved-contacts` requires `name` and `phoneNumber`:

```json
{
  "name": "Alex Rivera",
  "phoneNumber": "+1 (415) 555-2671"
}
```

The name is trimmed and must contain 1 to 100 characters. The phone number
must be an international number with 7 to 15 digits, starting with a non-zero
digit, with a maximum input length of 30 characters. It may include a leading
`+`, spaces, parentheses, periods, and hyphens; letters, extensions, and
other characters are rejected. Formatting characters are removed before
storage. For example, the number above is stored as `14155552671`. Each user
can save a phone number only once; duplicate normalized numbers return `409`.

Only a superadmin may include `userId` in the POST body to save a contact for
another account:

```json
{
  "userId": "665000000000000000000010",
  "name": "Alex Rivera",
  "phoneNumber": "14155552671"
}
```

For POST, unknown fields return `400`; a non-superadmin that includes
`userId` receives `403`. A malformed `userId` returns `400`, and an ID that
does not identify a user returns `404`.

Successful POST returns `201` with `{ "success": true, "data": <contact> }`.
The contact includes `_id`, `userId`, `name`, `phoneNumber`, `createdAt`, and
`updatedAt`. A staff member without phone visibility receives
`phoneNumber: null` in saved-contact list/create/update responses; the name is
still returned. The number remains stored for WhatsApp matching and is not
removed from the database.

`PATCH /api/saved-contacts/:contactId` accepts one or both mutable fields:

```json
{ "name": "Alex R.", "phoneNumber": "+14155552672" }
```

An empty body, unknown fields, invalid names, and invalid numbers return
`400`. The owner can edit their own contact; a superadmin can edit any
contact. `DELETE /api/saved-contacts/:contactId` follows the same permission
rule and returns `{ "success": true }`. A missing contact returns `404`;
attempting to manage another user's contact as an admin or staff member
returns `403`. On update, a number already saved by that same user returns
`409`. Successful PATCH returns `200` with the updated contact in `data`.

#### `GET /api/conversations?status=open`

Returns conversations, most recently updated first, in `data` (50 by default,
up to 100). `contactId` is populated with the contact object. `status` may be
`open` or `closed`; omit it to include both. An unrecognized status value is
ignored. Pass `nextCursor` as `after` to fetch the next page.
When the conversation phone number matches a saved contact, the API sets
`contactId.name` to that saved name and adds
`savedContact: { "_id": "...", "name": "..." }`. Admin and staff chat matching
uses contacts saved by their team; superadmin matching searches all users'
contacts. If multiple team members saved the same number, the current user's
entry is preferred, then the conversation owner's entry, then the most
recently updated match. If there is no match, `savedContact` is omitted and
the original contact fields are returned. The existing staff phone-visibility
rule still applies to `contactId.phoneNumber` and `contactId.whatsappUserId`.
For superadmins, a saved contact in the superadmin's own address book is
preferred and can provide a global display name across admin conversations.

#### `GET /api/conversations/:conversationId/messages?limit=50&before=<ISO-date>`

Returns `data` as a chronological array of messages (oldest first within the
page). `limit` defaults to 50 and must be an integer from 1 to 100. `before`
may be an ISO date for legacy clients, or the opaque `nextCursor` returned by
this endpoint. Cursor pagination is stable even when messages have the same
creation time. When more messages exist, use the returned `nextCursor` as
`before`; when it is `null`, there are no older messages. The response still
returns messages in chronological order. Invalid limit or cursor returns
`400`.

#### `PATCH /api/conversations/:conversationId`

Requires JSON `{ "status": "open" }` or `{ "status": "closed" }`. Returns the
updated conversation in `data`. A conversation is shared by its owner, contact,
and WhatsApp business phone number. A new incoming or successfully sent message
reuses that conversation and reopens it if it was closed.

### CSV exports

#### `GET /api/admin/exports?userId=<admin-or-staff-id>&type=all`

Requires an admin or superadmin bearer session; staff are not allowed to
export. The response is a streaming `text/csv` download and is marked
`Cache-Control: no-store`.

`type` is optional and defaults to `all`. Allowed values are `all`, `users`,
`contacts`, `saved-contacts`, `conversations`, and `messages`. `all` produces
one CSV containing all five datasets, distinguished by the `recordType`
column. The fixed columns are:

`recordType,id,ownerId,userId,conversationId,contactId,name,email,role,adminId,isActive,phoneNumber,whatsappUserId,profileName,direction,messageType,messageText,mediaId,mediaUrl,status,error,whatsappPhoneNumberId,whatsappTimestamp,lastMessageAt,createdAt,updatedAt`

`userId` must identify an admin or staff account. Admins may omit it to export
their own team, or specify one of their own staff; selecting another team's
account returns `403`. Superadmins must specify an admin or staff target.
Selecting an admin exports that admin and their staff. Selecting a staff
member exports that staff member's user/address-book records plus the shared
WhatsApp contacts, conversations, and messages belonging to their admin team.
The inbox is team-owned; messages are not attributed to individual staff.
An invalid ID returns `400`; unknown users or unsupported roles return `404`.

The export includes WhatsApp message metadata/text and available media IDs or
URLs; it does not download media binaries. Account password hashes, sessions,
FCM tokens, Meta access tokens, App Secrets, and webhook verify tokens are
never exported. Exports include phone numbers for authorized admins and
superadmins even if a staff member's phone visibility is disabled. Treat the
download as sensitive customer data.

### Sending messages

All send endpoints require authentication. Admins and staff use their team's
Meta configuration; only superadmins may include `userId` to select an
account/team. Recipients use international-format digits without `+`.
Meta's business-initiated messaging/template and recipient rules still apply.
The API persists a message after Meta accepts the send request. A successful
response does not mean the recipient received or read the message; webhook
status notifications update `status` later.

#### `POST /api/whatsapp/send`

Send a text message to a number:

```json
{ "to": "15551234567", "text": "Hello" }
```

Or send to a conversation:

```json
{ "conversationId": "mongodb-conversation-id", "text": "Hello again" }
```

Use one recipient selector: either `to` or `conversationId`. If both are
provided, `conversationId` takes precedence and `to` is ignored. The
conversation must belong to the caller's team (superadmins can access all
conversations). If a conversation is selected, the recipient phone number
comes from its contact.

Staff with phone visibility disabled must send using a `conversationId`; raw
`to` is disabled. The backend resolves a conversation's phone number
internally, so the number is not included in the staff response. For file
upload, use `multipart/form-data` with one `file` part and optional
`to` or `conversationId`, optional `text` caption, and optional admin `userId`.
The overall file upload limit is 16 MB; images are additionally limited to
5 MB. Accepted MIME types:

- Image: `image/jpeg`, `image/png`.
- Video: `video/mp4`, `video/3gpp`.
- Audio: `audio/aac`, `audio/amr`, `audio/mpeg`, `audio/mp4`, `audio/ogg`.
- Document: PDF, legacy Word/Excel/PowerPoint, OpenXML Word/Excel/PowerPoint,
  ZIP, and plain text.

For a remote file, use JSON with `mediaType` (`image`, `video`, `audio`, or
`document`), `mediaUrl` (HTTPS), optional `fileName` (documents), and optional
`text` caption. The URL must be publicly reachable by Meta. Captions are not
used for audio. Text is limited to 4096 characters; non-empty text or a media
file/URL is required. The outgoing message is saved in conversation history.

On success, `data.whatsapp` is Meta's send response and `data.message` is the
saved backend message. Meta API errors are returned as `502`; input validation
errors are `400`; missing configuration is `400`.

#### `POST /api/whatsapp/send/bulk`

Send one message to 1-100 recipients. Admins, superadmins, and staff with phone
visibility enabled use phone numbers:

```json
{
  "recipients": ["15551234567", "15557654321"],
  "text": "Service update"
}
```

Each recipient is converted to a string and must match the phone number format
described above; clients should send strings to avoid number-formatting
surprises. Duplicates are rejected. Multipart requests use a `recipients` field
containing a JSON-encoded array, plus optional `text` and `file` fields. A
media upload is sent once to Meta and reused for each recipient. Sends run
sequentially; the request may take longer as the recipient count increases.

Staff with phone visibility disabled instead send JSON with
`conversationIds`, an array of 1-100 conversation IDs in their team. Raw
`recipients` are rejected for these staff accounts. Multipart requests may
send `conversationIds` as a JSON-encoded array. Results identify a
`conversationId` rather than returning a customer phone number.

Response `data` contains `sent`, `failed`, and a `results` array. Each result
contains `to` (or `conversationId` for staff without phone access), `success`,
and either the saved `message` or an `error`. HTTP `200` means all succeeded,
`207` means partial success, and `502` means all failed. Top-level `success`
is true only when every send succeeds. Check recipient consent and applicable
Meta messaging rules before sending.

### Meta webhook

#### `GET /webhook/whatsapp`

Public Meta verification endpoint. Meta supplies `hub.mode`,
`hub.verify_token`, and `hub.challenge` as query parameters. For mode
`subscribe` and an active matching verify token, the API responds `200` with
the challenge as plain text; otherwise it responds `403`. Configure this
callback URL and matching verify token in Meta's webhook settings.

#### `POST /webhook/whatsapp`

Public endpoint for Meta only. The raw JSON request body is checked against
`X-Hub-Signature-256` using active configured app secrets. A missing/invalid
signature returns `401`. The API returns `200` after processing succeeds;
processing errors return `500` so Meta can retry. Incoming contacts,
conversations, and messages are stored under the account matching the
payload's `phone_number_id`. Repeated inbound message IDs are ignored.
Delivery/read/failure notifications update a stored message status. Subscribe
to the `messages` field.

The backend stores inbound media IDs but does not currently expose an endpoint
to download/proxy media. A Flutter client cannot fetch an image/audio/document
through this API; implement a secured media-download endpoint before expecting
the inbox to display inbound media.

### Health

See `GET /health` above. An unknown URL returns
`404 { "success": false, "message": "Route not found" }`.

## Data model

- **User summary:** `id`, `name`, `email`, `role` (`superadmin`, `admin`, or
  `staff`), `adminId`, `canViewCustomerPhone`, `isActive`.
- **Contact:** `_id`, `ownerId`, `whatsappUserId`, `phoneNumber`, `name`,
  `profileName`, `createdAt`, and `updatedAt`.
- **SavedContact:** `_id`, `userId` (the address-book owner), `name`,
  normalized `phoneNumber`, `createdAt`, and `updatedAt`.
- **Conversation:** `_id`, `ownerId`, `contactId` (contact object in the
  conversation-list response), `whatsappPhoneNumberId`, `status` (`open` or
  `closed`), `lastMessageAt`, `createdAt`, and `updatedAt`.
- **Message:** `_id`, `conversationId`, `whatsappMessageId`, `direction`
  (`incoming` or `outgoing`), `messageType`, `messageText`, `mediaId`,
  `mediaUrl`, `status` (`received`, `sent`, `delivered`, `read`, or `failed`),
  `whatsappTimestamp`, optional `error`, `createdAt`, and `updatedAt`.
  Fields without a value may be `null`.

The API returns MongoDB documents, so document IDs use `_id` in inbox/message
data (the user-summary response uses `id`). Flutter parsing models should
accept nullable message/contact fields and preserve unknown message types.

Example message shape from a conversation's messages endpoint:

```json
{
  "_id": "665000000000000000000001",
  "conversationId": "665000000000000000000002",
  "whatsappMessageId": "wamid.example",
  "direction": "incoming",
  "messageType": "text",
  "messageText": "Hello",
  "mediaId": null,
  "mediaUrl": null,
  "status": "received",
  "whatsappTimestamp": "2026-01-15T10:20:30.000Z",
  "error": null,
  "createdAt": "2026-01-15T10:20:31.000Z",
  "updatedAt": "2026-01-15T10:20:31.000Z"
}
```

Conversation-list responses have the same envelope with `data` as an array.
Each conversation's `contactId` is a populated contact document (not just an
ID); a contact's useful display fields are `profileName`, `name`, and
`phoneNumber` (which is `null` for staff without phone visibility).
When the API finds a saved-contact match, `savedContact.name` and
`contactId.name` contain the user's saved name.

## Flutter notes

For a complete role-aware client flow, secure token handling, pagination,
privacy-safe messaging, and Dart API client example, see
[FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md). Separate app workflows are
documented in [FLUTTER_SUPERADMIN_APP.md](./FLUTTER_SUPERADMIN_APP.md) and
[FLUTTER_ADMIN_STAFF_APP.md](./FLUTTER_ADMIN_STAFF_APP.md). The user-facing
feature summary is [FEATURES.md](./FEATURES.md).

Flutter calls this backend, never the Meta Graph API directly. Store session
tokens securely on-device; do not bundle Meta secrets in the app. A Meta
webhook cannot reach a private localhost address; configure a public HTTPS
deployment or secure development tunnel. There is no WebSocket/SSE endpoint:
refresh or poll the conversation/message endpoints to receive updates.

Minimal login, conversation-list, and send-text example using `package:http`.
This example sends to an existing conversation, which is the recommended
approach for staff:

```dart
import 'dart:convert';
import 'package:http/http.dart' as http;

class WhatsAppApi {
  WhatsAppApi(this.baseUrl);

  final String baseUrl; // e.g. https://your-service.example.com
  String? token; // Persist this with secure device storage in the app.

  Future<void> login(String email, String password) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'email': email, 'password': password}),
    );
    final body = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode != 200) {
      throw Exception(body['message'] ?? 'Login failed');
    }
    token = body['data']['token'] as String;
  }

  Future<Map<String, dynamic>> getConversations({String? status}) async {
    final uri = Uri.parse('$baseUrl/api/conversations').replace(
      queryParameters: status == null ? null : {'status': status},
    );
    final response = await http.get(uri, headers: {
      'Authorization': 'Bearer $token',
    });
    final body = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode != 200) {
      throw Exception(body['message'] ?? 'Could not load conversations');
    }
    return body;
  }

  Future<Map<String, dynamic>> sendTextToConversation(
      String conversationId, String text) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/whatsapp/send'),
      headers: {
        'Authorization': 'Bearer $token',
        'Content-Type': 'application/json',
      },
      body: jsonEncode({'conversationId': conversationId, 'text': text}),
    );
    final body = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode != 200) {
      throw Exception(body['message'] ?? 'Message could not be sent');
    }
    return body['data'] as Map<String, dynamic>;
  }
}
```

For file sending, use `http.MultipartRequest` at `/api/whatsapp/send`, set its
bearer `Authorization` header, add the file using field name `file`, and add
`to` or `conversationId` plus optional `text` as string fields. For bulk media,
pass `recipients` as a JSON-encoded string when the caller can see numbers.
Staff without phone visibility must use `conversationIds` for bulk sends.
Always handle non-2xx statuses and inspect the per-recipient `results` for bulk
sends. Do not treat HTTP `200` from the send endpoint as delivery
confirmation; check the message status after webhook updates are processed.
