# Flutter implementation: Superadmin app

This guide is for the separate Flutter application used only by accounts whose
API role is `superadmin`. It assumes the shared HTTP client and Firebase setup
in [FLUTTER_INTEGRATION.md](./FLUTTER_INTEGRATION.md). Use
[API.md](./API.md) for all authoritative fields, validations, and status
codes, and [FEATURES.md](./FEATURES.md) for the complete feature matrix.

The backend API is the security boundary. Still check the role in the app to
choose the right navigation, but never assume that a hidden screen authorizes
an API operation. The API rejects staff/admin calls to superadmin-only
operations.

## 1. App setup

Add the shared packages:

```shell
flutter pub add http flutter_secure_storage firebase_core firebase_messaging
flutter pub add flutter_local_notifications path_provider share_plus
```

`path_provider` and `share_plus` are for saving/sharing CSV exports;
`flutter_local_notifications` is optional if foreground push messages should
appear as local notifications rather than in-app banners. Configure Firebase
client files with `flutterfire configure`. Never bundle the Firebase Admin
service-account JSON, Meta access token, App Secret, or verify token in the
app.

Set one base URL per build flavor:

| Target | Base URL example |
|---|---|
| Android emulator | `http://10.0.2.2:3000` |
| iOS simulator | `http://localhost:3000` |
| Physical test device | `http://<computer-LAN-IP>:3000` |
| Production | `https://<api-host>` |

Use HTTPS in production. Keep environment URLs in build configuration; do not
hardcode development URLs in screens.

## 2. Authentication and app navigation

1. Login with `POST /api/auth/login` using `{ "email": "...", "password":
   "..." }`.
2. Store `data.token` using `flutter_secure_storage`; keep `data.user` in
   memory as the current session model.
3. This app should continue only when `data.user.role == "superadmin"`.
   Otherwise sign out locally and show an access-denied message.
4. On app restart, load the token from secure storage and call
   `GET /api/auth/me`. Use the returned user as the authoritative role/status.
   On `401`, delete the token and return to login.
5. Sessions last seven days; there is no refresh endpoint. Do not treat
   `expiresAt` as proof that a session remains valid—handle `401` on every
   protected request.
6. On logout call `POST /api/auth/logout`, then clear local auth state. If
   this app registered an FCM device, unregister it first where possible.

Suggested navigation:

- **Overview:** health/readiness indicator and team/account shortcut.
- **Admins & staff:** paged account list, filters, create/edit, staff
  assignment and phone-visibility controls.
- **Global inbox:** all-team contacts/conversations/messages.
- **Saved contacts:** all saved contacts, per-user filter, superadmin global
  aliases.
- **WhatsApp accounts:** one row per team configuration and edit/deactivate.
- **Exports:** select an admin or staff member, choose dataset, download CSV.
- **Notifications/devices:** this signed-in superadmin's FCM devices.

## 3. Account and hierarchy screens

### Load admins and their staff

Use `GET /api/admin/users?role=admin&limit=50`. Append pages by passing
`nextCursor` as `after` while preserving `role=admin` and `limit`. To list
staff assigned to one admin, call
`GET /api/admin/users?adminId=<admin-id>&limit=50`; that filter returns that
admin's staff, not the admin record. To browse all users, omit both filters
and paginate the full result.

User summaries contain:

```text
id, name, email, role, adminId, canViewCustomerPhone, isActive
```

Never expect a password or password hash in a response. The backend does not
provide account deletion or email-based password recovery.

### Create admin

```dart
await api.createAccount({
  'name': name.trim(),
  'email': email.trim(),
  'password': password,
  'role': 'admin',
});
```

`role` can be omitted for a superadmin and defaults to `admin`. Passwords must
be at least 10 characters; duplicate email returns `409`.

### Create staff for a selected admin

The `adminId` is mandatory when a superadmin creates staff. It must identify
an active admin:

```dart
await api.createAccount({
  'name': name.trim(),
  'email': email.trim(),
  'password': password,
  'role': 'staff',
  'adminId': selectedAdmin.id,
});
```

Do not use the superadmin's own ID as `adminId`. The backend rejects that
assignment. An admin creating staff in the admin/staff app omits `adminId`;
the API assigns that staff member to the signed-in admin.

### Update account / permissions

Call `PATCH /api/admin/users/:userId` through `api.updateAccount(userId,
changes)`. Supported fields:

- `name`: non-empty string.
- `password`: at least 10 characters; invalidates all sessions for that user.
- `isActive`: boolean. Deactivation invalidates sessions.
- `role`: `admin` or `staff`; cannot assign `superadmin`.
- `adminId`: for staff assignment/reassignment; must identify an active admin.
- `canViewCustomerPhone`: boolean, staff only.

When changing an admin account to staff, provide `adminId`. Reassign an admin's
staff before demoting that admin. The last active superadmin cannot be
deactivated/demoted. Show API error messages instead of optimistically
assuming the change succeeded.

Phone privacy is a per-staff permission, not an admin-wide display setting:

```dart
await api.setStaffPhoneVisibility(staff.id, false);
```

`false` hides `phoneNumber` and `whatsappUserId` from that staff member in
contacts, conversations, and saved-contact responses. `true` grants access
again. Admins and superadmins retain visibility.

## 4. Global inbox and saved names

### Load all teams

Call `GET /api/contacts` and `GET /api/conversations` with `limit` (default
50, max 100). Both return:

```json
{
  "success": true,
  "data": [],
  "nextCursor": "opaque-cursor-or-null"
}
```

Send `nextCursor` as `after` to load more; preserve filters between requests.
For conversations, optional `status` is `open` or `closed`. The API returns
all teams for a superadmin, and conversations include `ownerId` and a populated
`contactId`.

The current inbox endpoints do not accept a superadmin `userId`/`adminId`
filter. Do not label a client-side filtered subset as a complete team inbox
until all pages have been fetched. For large deployments, show the global
inbox and its paging state; use server-scoped exports for accurate reports.
Build a team selector for settings, users, sends, and exports where those APIs
accept a target ID.

Conversation display fallback:

1. `savedContact.name`
2. `contactId.name`
3. `contactId.profileName`
4. `contactId.phoneNumber`
5. `"Unknown contact"`

For superadmins, `phoneNumber` is visible. Use `ownerId` to map a conversation
to its admin/team: admins have their own `_id` as owner; staff conversations
are stored under their admin's `_id`. Resolve the display name from the
account list. Do not assume a conversation is owned by an individual staff
member.

### Read messages

Call:

```text
GET /api/conversations/<conversationId>/messages?limit=50
```

Messages are returned oldest-to-newest within that page. For older messages,
send the response `nextCursor` as `before`:

```text
GET /api/conversations/<conversationId>/messages?limit=50&before=<nextCursor>
```

Keep the cursor opaque; do not parse or construct it. The limit is 1-100 and
defaults to 50. Add older messages to the beginning of the local list while
deduplicating by message `_id`. Poll/refresh to obtain new messages; there is
no WebSocket/SSE endpoint.

Message fields include `_id`, `conversationId`, `direction`, `messageType`,
`messageText`, `mediaId`, `mediaUrl`, `status`, `whatsappTimestamp`, `error`,
`createdAt`, and `updatedAt`. Fields may be null and new/unknown WhatsApp
message types should render a safe fallback.

### Conversation status

Call `PATCH /api/conversations/:conversationId` with
`{ "status": "open" }` or `{ "status": "closed" }`. On success update local
state and refresh the conversation list. A later incoming or successfully sent
message reopens the same conversation for that customer and WhatsApp business
line.

### Save names across teams

- To make a global superadmin alias, create a saved contact **without**
  `userId`. It is stored in the superadmin's own address book and takes
  precedence on matching chats in the global superadmin inbox.
- To save for one specific admin/staff account, include that account's
  `userId` in `POST /api/saved-contacts`.
- `GET /api/saved-contacts` without `userId` lists all saved contacts; with
  `userId`, it filters to that owner. Pagination uses `nextCursor`/`after`.
- The request requires a name (1-100 chars) and international phone number
  (7-15 digits after allowed formatting is removed). Duplicate normalized
  numbers per owner return `409`.
- Edit/delete by saved-contact `_id`. Superadmins can edit/delete entries for
  any user.

## 5. WhatsApp configuration

For the configuration list call `GET /api/settings/whatsapp` with no
`userId`; the response is an array containing `ownerId`, public identifiers,
`isActive`, `credentialsConfigured`, and `updatedAt`. Join `ownerId` to the
user list to show the team name.

To load one team's configuration, call
`GET /api/settings/whatsapp?userId=<admin-or-staff-id>`. A staff target resolves
to its admin's shared configuration.

To create/update a configuration, send `PUT /api/settings/whatsapp` as JSON.
For a superadmin, include `userId` in the body:

```json
{
  "userId": "665000000000000000000020",
  "appId": "meta-app-id",
  "businessAccountId": "business-account-id",
  "phoneNumberId": "phone-number-id",
  "graphApiVersion": "v23.0",
  "accessToken": "secret-access-token",
  "appSecret": "secret-app-secret",
  "verifyToken": "secret-verify-token",
  "isActive": true
}
```

For a new config all fields are required. On an existing config, unchanged
secrets (`accessToken`, `appSecret`, `verifyToken`) may be omitted. GET never
returns secret values; it returns only `credentialsConfigured`. Do not put
secrets in local preferences, analytics, crash reports, logs, or API response
models. When editing an existing config, keep blank secret form fields out of
the update body. `isActive` defaults to `true` on each save if omitted, so
include its current value when editing to avoid accidental reactivation.
`DELETE /api/settings/whatsapp` deactivates the config but retains it; include
`{ "userId": "..." }` in the delete body for superadmin targeting.

## 6. Send messages

The superadmin's own account is not a WhatsApp team by default. To send using
an admin's WhatsApp account, include that admin's or one of its staff's
`userId` in the request body.

### Text

```json
{
  "userId": "665000000000000000000020",
  "conversationId": "665000000000000000000030",
  "text": "Hello"
}
```

Instead of `conversationId`, one may use `to: "15551234567"` for an
international number. If both are provided, `conversationId` takes
precedence. Text is limited to 4096 characters. Success means Meta accepted
the send, not that it was delivered/read; fetch message history for later
status updates.

### Bulk text

Use 1-100 unique phone numbers in `recipients`, or conversation IDs in
`conversationIds`. For a selected team include `userId`. Inspect `data.sent`,
`data.failed`, and each result. HTTP 207 means partial success; 502 means all
recipients failed. Do not retry an entire partial batch without checking
results, or already-sent recipients may receive duplicates.

### Media

The API accepts one multipart `file` (maximum 16 MB; images maximum 5 MB) or a
public HTTPS `mediaUrl`. Supported types are image, video, audio, and
document; the MIME allowlist is in [API.md](./API.md#sending-messages). Never
set multipart `Content-Type` manually; `MultipartRequest` supplies the
boundary. In bulk uploads, a media file is uploaded once and reused.

Inbound media IDs are recorded, but there is no endpoint for Flutter to
download/proxy inbound media. Do not attempt to call the Meta Graph API
directly from the superadmin app.

## 7. CSV reports

The export page should require an explicit target:

1. Select an admin (whole team: admin plus staff) or a staff member (only that
   staff member).
2. Select `all`, `users`, `contacts`, `saved-contacts`, `conversations`, or
   `messages`.
3. Call `GET /api/admin/exports?userId=<target-id>&type=<type>` with bearer
   auth. The response is CSV bytes, not a JSON envelope.
4. Save `response.bodyBytes` to app documents/cache using `path_provider`, or
   pass bytes to `share_plus`. Use a filename ending in `.csv`; display
   success only after the write/share operation succeeds.

Example using the shared `WhatsAppApi`:

```dart
import 'dart:io';
import 'package:path_provider/path_provider.dart';

final response = await api.exportReport(
  type: 'all',
  userId: selectedAdmin.id,
);
final directory = await getTemporaryDirectory();
final file = File('${directory.path}/team-report.csv');
await file.writeAsBytes(response.bodyBytes, flush: true);
```

The CSV has a `recordType` column and a shared set of columns. It includes
message text and media IDs/URLs, not binary media. It excludes passwords,
sessions, FCM tokens, and Meta secrets. Phone numbers are included, so treat
the downloaded file as sensitive customer data and avoid public/shared
storage.
Selecting a staff member exports that member's account/address-book records
plus the admin team's shared inbox records; the API does not track which staff
member sent or handled each message.

## 8. Push notifications

Register this app's FCM token for the signed-in superadmin with
`POST /api/notifications/devices` (`token`, `platform`, `enabled`). Store the
returned device `_id`, not the token, for toggling/unregistering. Push is
per-device and all roles manage only their own devices.

Handle these data types: `incoming_message`, `outbound_delivery_failed`,
`conversation_status_changed`, `user_account_changed`,
`whatsapp_settings_changed`, and `outbound_send_result`. Route using the
included IDs and then refetch through the API. Push content does not include
message bodies or phone numbers. For server push delivery,
`FIREBASE_SERVICE_ACCOUNT_JSON` must be configured on the backend; a `503`
when enabling a device means server Firebase configuration is unavailable.

## 9. Error handling and acceptance checklist

- `400`: show validation/unsupported-input details.
- `401`: clear secure token and return to login.
- `403`: show that the selected operation/team is not permitted.
- `404`: target account or conversation no longer exists.
- `409`: duplicate email/number or protected role transition.
- `207`: show partial bulk result; preserve per-recipient success/failure.
- `502`: WhatsApp rejected the request or all bulk sends failed.
- `503`: Firebase push cannot be enabled on the server.

Before release, verify:

- Only a superadmin can enter the app; login restore uses `/api/auth/me`.
- Admin list and staff list consume every cursor page and preserve filters.
- A new staff account cannot be created without selecting an active admin.
- Phone privacy changes are reflected after refresh; null phone values render
  safely.
- Global inbox cursors and message `before` cursors are not mixed up.
- Settings screens never expect GET responses to contain secret values.
- A partial send displays which recipients succeeded and does not blindly
  resubmit them.
- CSV download handles binary response bytes and displays errors for non-2xx
  responses.
- FCM permission denial, token refresh, logout, and push taps are handled.
- The app never calls Meta or contains backend/Firebase service secrets.
