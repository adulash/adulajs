import mail from '@adonisjs/mail/services/main'
import db from '@adonisjs/lucid/services/db'
import { deliverNotificationMail, type MailSender } from 'adula'
import env from '#start/env'

/** An absolute link to a notification's record, for messages read outside the application. */
export function recordLink(target: { resource: string; recordId: number }) {
  return new URL(`/resources/${target.resource}/${target.recordId}`, env.get('APP_URL')).toString()
}

/**
 * The absolute link an e-mail carries: the notification's open address, which marks it read,
 * opens its record or task and returns to the notifications page.
 */
function messageLink(message: Parameters<MailSender>[0]) {
  if (message.open) return new URL(message.open, env.get('APP_URL')).toString()
  return message.target ? recordLink(message.target) : null
}

/** Sends one notification e-mail through the configured mailer. */
export const sendNotificationMail: MailSender = async (message) => {
  const link = messageLink(message)
  await mail.send((email) => {
    email
      .to(message.to, message.name ?? undefined)
      .subject(message.subject)
      .text(link ? `${message.text}\n\n${link}` : message.text)
  })
}

/** Sends pending templated notification e-mails through the configured mailer. */
export function deliverNotificationEmails() {
  return deliverNotificationMail(db.connection().getWriteClient(), sendNotificationMail)
}
