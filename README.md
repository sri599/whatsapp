# WhatsApp Integration

Node.js 20.19+ + Express + MongoDB Atlas + Redis + WhatsApp Cloud API.
Deployable to Render.

## Quick start

1. `npm install`
2. Fill in `.env` (never commit it). Configure `REDIS_URL` for shared caching
   across production instances.
3. `npm run dev`
4. Open http://localhost:3000/health

## Endpoints

| Method | Path                | Purpose                          |
|--------|---------------------|----------------------------------|
| GET    | /health             | Health check                     |
| GET    | /webhook/whatsapp   | Meta webhook verification        |
| POST   | /webhook/whatsapp   | Incoming messages/status updates |
| POST   | /api/auth/login     | Sign in and receive a session    |
| GET    | /api/contacts       | List contacts                    |
| GET, POST, PATCH, DELETE | /api/saved-contacts | Manage saved contacts |
| GET, POST, PATCH, DELETE | /api/notifications/devices | Manage push devices |
| GET    | /api/conversations  | List conversations               |
| GET    | /api/admin/exports  | Export scoped admin reports as CSV |
| POST   | /api/whatsapp/send  | Send a text or media message     |
| POST   | /api/whatsapp/send/bulk | Send to multiple recipients |

## API testing

- Importable Postman collection: [postman/WhatsApp-Integration.postman_collection.json](postman/WhatsApp-Integration.postman_collection.json)
- Complete endpoint reference: [docs/API.md](docs/API.md)
- Feature/role matrix: [docs/FEATURES.md](docs/FEATURES.md)
- Shared Flutter setup/client guide: [docs/FLUTTER_INTEGRATION.md](docs/FLUTTER_INTEGRATION.md)
- Superadmin Flutter app: [docs/FLUTTER_SUPERADMIN_APP.md](docs/FLUTTER_SUPERADMIN_APP.md)
- Admin/staff Flutter app: [docs/FLUTTER_ADMIN_STAFF_APP.md](docs/FLUTTER_ADMIN_STAFF_APP.md)

## Send a message

Send requests require `Authorization: Bearer <token>` after signing in.
Configure a WhatsApp Cloud API account through `PUT /api/settings/whatsapp`.
The API includes role-based account management, inbox, media, and bulk
messaging endpoints.

Admins and staff can manage their own saved contacts through
`/api/saved-contacts`; superadmins can view and manage contacts for any user.
Saved names are used for matching chat numbers in the conversation response.
Numbers must be entered in international format and are stored as digits only.
Saved contacts created by a superadmin under their own account are global to
that superadmin's inbox and can name matching chats across all admin accounts.

Admins can create staff accounts only in their own team. Superadmins can create
staff for an active admin by providing `adminId`. The user list supports
`limit`, `after`, `role`, and (for superadmins) `adminId` query parameters.
Inbox messages support `limit` and a `before` value returned as `nextCursor`;
the older ISO-date `before` form remains supported.
On startup, staff mapped to a non-admin account are left unmapped rather than
being silently assigned to another team; a superadmin must assign them an
active admin with `PATCH /api/admin/users/:userId` and `adminId` before they
regain team access. Staff mapped to an inactive admin remain associated but
cannot sign in until that admin is reactivated or they are reassigned.

Superadmins and admins can download CSV reports from
`GET /api/admin/exports?userId=<admin-or-staff-id>&type=<type>`. Types are
`all`, `users`, `contacts`, `saved-contacts`, `conversations`, and `messages`.
An admin may omit `userId` to export the admin and all of their staff, or select
one of their staff. Superadmins must choose an admin or staff account. Staff
accounts cannot export reports.

WhatsApp access tokens, App Secrets, and webhook verify tokens do not expire
from this service's database. `GET /api/settings/whatsapp` deliberately omits
secret values and returns `credentialsConfigured` instead; omitted secret
properties in a later `PUT` retain the previously encrypted values. Keep
`APP_ENCRYPTION_KEY` stable: changing it makes existing encrypted credentials
undecryptable. Meta access tokens themselves can expire or be revoked by Meta,
which does not clear the stored value but can cause API requests to fail.
Phone-number privacy is enforced on inbox and saved-contact responses for
staff without `canViewCustomerPhone`; it does not remove numbers from storage
or from admin exports.

## Deploy to Render

- Build command: `npm install`
- Start command: `npm start`
- Set `MONGODB_URI`, `APP_ENCRYPTION_KEY`, `ADMIN_EMAIL`, and
  `ADMIN_PASSWORD` in Render's Environment tab. Set `REDIS_URL` to enable
  shared caching; `MONGODB_MAX_POOL_SIZE` and `MONGODB_MIN_POOL_SIZE` are
  optional pool settings.
- Set `FIREBASE_SERVICE_ACCOUNT_JSON` as a server-side secret to enable push
  notifications. Never commit or add the service-account JSON to Flutter.
- Webhook callback URL: `https://YOUR-APP.onrender.com/webhook/whatsapp`
- Configure the webhook verify token in WhatsApp settings; subscribe to the `messages` field.

## Security notes

- Webhook payloads are validated with `X-Hub-Signature-256` (raw body + App Secret).
- Messages are de-duplicated by `whatsappMessageId`.
- Meta credentials are encrypted in MongoDB using `APP_ENCRYPTION_KEY`.
- Tighten MongoDB Atlas network access when possible.
