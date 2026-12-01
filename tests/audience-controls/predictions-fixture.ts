import { purchasePredictionMinimum } from '../../src/core/features/insights/retention/prediction-fields';

const day = 86_400_000;
const minimum = purchasePredictionMinimum;

export async function seedPredictionOrders(sql: (statement: string) => Promise<unknown>) {
  const now = Date.now(), midnight = Math.floor(now / day) * day;
  const oldest = midnight - (minimum.days + 1) * day;
  const first = midnight - 101 * day;
  const nextOrderDate = new Date(midnight + 34 * day).toISOString().slice(0, 10);
  // One fewer purchaser than required, with the full history span. Paid orders
  // for the last two contacts are fully refunded or in the future.
  await sql(`
    CREATE TABLE task_authoring_commerce (id TEXT);
    WITH RECURSIVE people(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM people WHERE n<${minimum.customers})
    INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at)
    SELECT 'forecast-'||n,'forecast-'||n||'@example.test','Forecast '||n,
      CASE WHEN n=0 THEN 'subscribed' ELSE 'never-subscribed' END,'never-subscribed',${oldest},${now} FROM people;
    INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
    VALUES ('forecast-address','forecast-0','forecast-0@example.test','subscribed',${oldest},${oldest},${now});
    INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,frequency_disclosure,
      destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
    VALUES ('forecast-consent','forecast-0','email','forecast-0@example.test','Mango','newsletter','Monthly','US',
      'recorded','Synthetic signup','Monthly newsletter','v1',${oldest},1,${oldest},${oldest},${now});
    INSERT INTO commerce_source_capabilities(id,source_type,available,detail,updated_at)
    VALUES ('forecast-order','order',1,'Synthetic order sync',${now}),('forecast-refund','refund',1,'Synthetic refund sync',${now});
    INSERT INTO source_syncs(id,source_type,last_successful_at,created_at,updated_at)
    VALUES ('forecast-order','order',${now},${now},${now}),('forecast-refund','refund',${now},${now},${now});
    WITH examples(id,contact_id,at,gross,refund,qualifying,currency) AS (
      VALUES ('first','forecast-0',${first},200000,0,1,'USD'),
        ('second','forecast-0',${midnight - 71 * day},100000,0,1,'USD'),
        ('repeat','forecast-0',${midnight - 11 * day},300000,100000,1,'USD'),
        ('oldest','forecast-1',${oldest},2000,0,1,'USD'),
        ('latest','forecast-2',${midnight - day},2000,0,1,'EUR'),
        ('unpaid','forecast-${minimum.customers - 1}',${midnight - 20 * day},2000,0,0,'USD'),
        ('returned','forecast-${minimum.customers}',${midnight - 20 * day},2000,2000,1,'USD'),
        ('future','forecast-${minimum.customers}',${midnight + 5 * day},2000,0,1,'USD')
    ), orders AS (
      SELECT * FROM examples
      UNION ALL
      SELECT id,id,${midnight - 20 * day},2000,0,1,'USD' FROM contacts
      WHERE id LIKE 'forecast-%' AND CAST(substr(id,10) AS INTEGER) BETWEEN 3 AND ${minimum.customers - 2}
    )
    INSERT INTO source_records(id,provider,source_type,provider_source_id,contact_id,occurred_at,payload,payload_digest,created_at,updated_at)
    SELECT 'forecast-order-'||id,'shopify','order','forecast-order-'||id,contact_id,at,
      json_object('lines',json_array(),'refunds',json_array(),'gross',gross,'refund',refund,'qualifying',qualifying,'currency',currency),id,${now},${now} FROM orders;
    INSERT INTO commerce_orders(source_record_id,provider_order_id,contact_id,purchased_at,gross_amount_minor,reported_refund_minor,currency,qualifying,was_qualifying,financial_status,updated_at)
    SELECT id,provider_source_id,contact_id,occurred_at,payload->>'gross',payload->>'refund',payload->>'currency',
      payload->>'qualifying',payload->>'qualifying',CASE WHEN payload->>'qualifying'=1 THEN 'PAID' ELSE 'PENDING' END,occurred_at
    FROM source_records WHERE id LIKE 'forecast-order-%';
  `);
  return {
    first, oldest, day, nextOrderDate,
    async addAnnualHistoryAndLateRefund() {
      await sql(`UPDATE commerce_orders SET purchased_at=${midnight - 400 * day},updated_at=${midnight - 400 * day} WHERE provider_order_id='forecast-order-oldest';
        UPDATE source_records SET contact_id='forecast-1' WHERE id='forecast-order-second';
        INSERT INTO commerce_refunds(provider_refund_id,provider_order_id,source_record_id,contact_id,financial_state,
          original_amount_minor,amount_minor,currency,occurred_at,updated_at)
        VALUES ('late-refund','forecast-order-first','forecast-order-first','forecast-0','SUCCESS',100,100,'USD',${now},${now});`);
    },
    async reachCustomerMinimum() {
      await sql(`UPDATE commerce_orders SET qualifying=1,was_qualifying=1,financial_status='PAID' WHERE provider_order_id='forecast-order-unpaid';
        UPDATE commerce_orders SET purchased_at=${oldest + day} WHERE provider_order_id='forecast-order-oldest';`);
    },
    async reachHistoryMinimum() {
      await sql(`UPDATE commerce_orders SET purchased_at=${oldest} WHERE provider_order_id='forecast-order-oldest';`);
    },
  };
}
