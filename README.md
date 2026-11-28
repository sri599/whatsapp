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
| POST   | /api/whatsapp/send  | Send a text or media message     |
| POST   | /api/whatsapp/send/bulk | Send to multiple recipients |

## API testing

- Importable Postman collection: [postman/WhatsApp-Integration.postman_collection.json](postman/WhatsApp-Integration.postman_collection.json)

## Send a message

Send requests require `Authorization: Bearer <token>` after signing in.
Configure a WhatsApp Cloud API account through `PUT /api/settings/whatsapp`.
The API includes role-based account management, inbox, media, and bulk
messaging endpoints.

Admins and staff can manage their own saved contacts through
`/api/saved-contacts`; superadmins can view and manage contacts for any user.
Saved names are used for matching chat numbers in the conversation response.
Numbers must be entered in international format and are stored as digits only.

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
