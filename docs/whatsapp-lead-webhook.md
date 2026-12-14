# WhatsApp Flow → Odoo CRM lead

The eligibility option in the WhatsApp Flow posts here. Compensall creates a CRM lead with origin WhatsApp. It does not open a Helpdesk ticket and it does not start JoaquAIm. That screening stays on the existing Odoo automation, which has to include this origin.

## Endpoint

- **URL:** `https://www.compensall.com/api/whatsapp/lead`
- **Method:** `POST`
- **Header:** `x-whatsapp-webhook-secret: <WHATSAPP_LEAD_WEBHOOK_SECRET>`
- **Content-Type:** `application/json`

The route answers 503 until `WHATSAPP_LEAD_WEBHOOK_SECRET` is set and Odoo is configured.

## Body

```json
{
  "name": "Maria Silva",
  "flightNumber": "TP1234",
  "flightDate": "2026-03-01",
  "phone": "+351912345678",
  "lang": "pt_PT"
}
```

`email` is optional. The same fields are accepted as `full_name`, `flight_number`, `flight_date`, `wa_id` and `language`, including one `{ "data": { ... } }` wrapper.

`phone` is the WhatsApp number of the chat, digits with country code. `lang` uses the same codes as the site icon (`en`, `pt_PT`, `pt_BR`, `de`, `fr`, `es`, `nl`, `hu`, `ro`, `sq`). `pt_BR` also applies the CRM tag `BR`.

The same phone, flight number and date update the existing lead instead of creating another one.

## Lead written in Odoo

- Model: `crm.lead`
- Source: `WhatsApp`
- Medium: `WhatsApp Flow`
- Campaign: `WhatsApp Eligibility`
- Tag: `WhatsApp` (and `BR` when the language is Brazilian Portuguese)

The tag `Form Incomplete` is not applied, so the website recovery emails do not go out for these chats.
