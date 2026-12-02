type NewsletterFirstContent = {
  listName: string;
  senderName: string | null;
  replyToEmail: string | null;
  physicalAddress: string | null;
};

export function loadNewsletterFirstContent(db: D1Database) {
  return db.prepare(`SELECT list_name AS listName, sender_name AS senderName, reply_to_email AS replyToEmail,
    physical_address AS physicalAddress FROM newsletter_first_content WHERE id='newsletter'`).first<NewsletterFirstContent>();
}
