-- Conecta rewards: private server-only tables; no existing coupon/order behavior changes.
BEGIN;
CREATE SCHEMA reward_private;
REVOKE ALL ON SCHEMA reward_private FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON SCHEMA reward_private FROM %I',role_name);
  END IF;
 END LOOP;
END $$;
CREATE TABLE reward_private.campaigns (
 id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES public.restaurants(id),
 name text NOT NULL, enabled boolean NOT NULL DEFAULT false,
 approved_at timestamptz, approved_by text, terms text NOT NULL DEFAULT '', privacy_url text NOT NULL DEFAULT '',
 revision integer NOT NULL DEFAULT 1, cooldown_days integer NOT NULL DEFAULT 7 CHECK(cooldown_days BETWEEN 1 AND 365),
 validity_days integer NOT NULL DEFAULT 7 CHECK(validity_days BETWEEN 1 AND 365),
 daily_limit integer CHECK(daily_limit > 0), total_limit integer CHECK(total_limit > 0),
 budget numeric(12,2) CHECK(budget >= 0), starts_at timestamptz, ends_at timestamptz,
 start_time time, end_time time, timezone text NOT NULL DEFAULT 'America/Mexico_City',
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(restaurant_id,id),
 CHECK(NOT enabled OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND length(terms)>0 AND length(privacy_url)>0))
);
CREATE UNIQUE INDEX reward_active_campaign ON reward_private.campaigns(restaurant_id) WHERE enabled;
CREATE TABLE reward_private.prizes (
 id text NOT NULL, campaign_id text NOT NULL, restaurant_id text NOT NULL,
 label text NOT NULL, type text NOT NULL CHECK(type IN ('NONE','PERCENTAGE','PRODUCT','MODIFIER','BUY_ONE_GET_ONE')),
 weight_bp integer NOT NULL CHECK(weight_bp BETWEEN 0 AND 10000), value numeric(12,2),
 menu_item_id text REFERENCES public.menu_items(id), modifier_id text, enabled boolean NOT NULL DEFAULT true,
 min_order numeric(12,2) NOT NULL DEFAULT 0 CHECK(min_order >= 0),
 estimated_cost numeric(12,2) CHECK(estimated_cost >= 0),
 daily_limit integer CHECK(daily_limit > 0), total_limit integer CHECK(total_limit > 0),
 PRIMARY KEY(campaign_id,id), UNIQUE(restaurant_id,campaign_id,id),
 FOREIGN KEY(restaurant_id,campaign_id) REFERENCES reward_private.campaigns(restaurant_id,id),
 CHECK(type <> 'PERCENTAGE' OR (value IS NOT NULL AND value > 0 AND value <= 100))
);
CREATE TABLE reward_private.verifications (
 id text PRIMARY KEY, restaurant_id text NOT NULL, campaign_id text NOT NULL,
 phone_hash text NOT NULL, session_hash text NOT NULL, provider_sid text,
 revision integer NOT NULL, attempts integer NOT NULL DEFAULT 0,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 verified_at timestamptz, consumed_at timestamptz,
 FOREIGN KEY(restaurant_id,campaign_id) REFERENCES reward_private.campaigns(restaurant_id,id)
);
CREATE INDEX reward_verify_phone ON reward_private.verifications(restaurant_id,phone_hash,created_at DESC);
CREATE TABLE reward_private.spins (
 id text PRIMARY KEY, restaurant_id text NOT NULL, campaign_id text NOT NULL, prize_id text NOT NULL,
 verification_id text NOT NULL UNIQUE REFERENCES reward_private.verifications(id),
 customer_id text REFERENCES public.customers(id), phone_hash text NOT NULL, request_id text NOT NULL,
 terms_revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(restaurant_id,request_id), UNIQUE(restaurant_id,id),
 FOREIGN KEY(restaurant_id,campaign_id,prize_id) REFERENCES reward_private.prizes(restaurant_id,campaign_id,id)
);
CREATE INDEX reward_spin_phone ON reward_private.spins(restaurant_id,phone_hash,created_at DESC);
CREATE INDEX reward_spin_limits ON reward_private.spins(campaign_id,prize_id,created_at);
CREATE TABLE reward_private.coupons (
 id text PRIMARY KEY, restaurant_id text NOT NULL, spin_id text NOT NULL UNIQUE,
 code text NOT NULL UNIQUE, prize_snapshot jsonb NOT NULL, estimated_cost numeric(12,2) NOT NULL CHECK(estimated_cost >= 0),
 issued_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'AVAILABLE' CHECK(status IN ('AVAILABLE','REDEEMED','CANCELLED')),
 FOREIGN KEY(restaurant_id,spin_id) REFERENCES reward_private.spins(restaurant_id,id),
 UNIQUE(restaurant_id,id)
);
CREATE TABLE reward_private.redemptions (
 id text PRIMARY KEY, restaurant_id text NOT NULL, coupon_id text NOT NULL,
 order_id text NOT NULL REFERENCES public.orders(id), location_id text NOT NULL REFERENCES public.locations(id),
 actor_id text NOT NULL, action text NOT NULL CHECK(action IN ('REDEEM','REVERSE')),
 cost numeric(12,2) NOT NULL CHECK(cost >= 0), discount_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(discount_amount >= 0), cost_is_estimate boolean NOT NULL DEFAULT true, reason text, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(restaurant_id,coupon_id) REFERENCES reward_private.coupons(restaurant_id,id)
);
CREATE UNIQUE INDEX reward_redeem_once ON reward_private.redemptions(coupon_id) WHERE action='REDEEM';
CREATE UNIQUE INDEX reward_order_once ON reward_private.redemptions(order_id) WHERE action='REDEEM';
CREATE UNIQUE INDEX reward_reverse_once ON reward_private.redemptions(coupon_id) WHERE action='REVERSE';
CREATE TABLE reward_private.events (
 id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES public.restaurants(id),
 event text NOT NULL CHECK(event IN ('visit','menu','whatsapp','maps','review','reward')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reward_event_stats ON reward_private.events(restaurant_id,created_at,event);
DO $$ DECLARE t text; role_name text; BEGIN
 FOREACH t IN ARRAY ARRAY['campaigns','prizes','verifications','spins','coupons','redemptions','events'] LOOP
  EXECUTE format('ALTER TABLE reward_private.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON reward_private.%I FROM PUBLIC',t);
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
    EXECUTE format('REVOKE ALL ON reward_private.%I FROM %I',t,role_name);
   END IF;
  END LOOP;
 END LOOP;
END $$;
-- Seed only the intended restaurant, and leave it disabled.
INSERT INTO reward_private.campaigns(id,restaurant_id,name)
SELECT 'master-conecta-initial',id,'Master Ruleta' FROM public.restaurants WHERE slug='master-burguer-s';
INSERT INTO reward_private.prizes(id,campaign_id,restaurant_id,label,type,weight_bp,value)
SELECT p.id,c.id,c.restaurant_id,p.label,p.type,p.weight,p.value FROM reward_private.campaigns c
CROSS JOIN (VALUES
 ('cheese','Extra de queso gratis','MODIFIER',2500,NULL::numeric),
 ('discount10','10% de descuento','PERCENTAGE',2000,10),
 ('fries','Papas gratis','PRODUCT',1500,NULL),
 ('soda','Refresco gratis','PRODUCT',1000,NULL),
 ('discount15','15% de descuento','PERCENTAGE',500,15),
 ('dessert','Postre gratis','PRODUCT',400,NULL),
 ('drinks','2x1 en bebidas sin alcohol','BUY_ONE_GET_ONE',500,NULL),
 ('burger','Hamburguesa clásica gratis','PRODUCT',100,NULL),
 ('none','Sigue participando','NONE',1500,NULL)
) p(id,label,type,weight,value) WHERE c.id='master-conecta-initial';
-- Draft-only mappings verified in the Master catalog. The reservation uses the
-- retail face value as a conservative estimate until actual recipe costs are
-- reviewed; never mark this draft approved or enabled in a migration.
UPDATE reward_private.prizes p SET
 label=v.label,menu_item_id=m.id,modifier_id=CASE WHEN v.modifier_id IS NULL THEN NULL ELSE mo.id END,
 value=v.face_value,estimated_cost=v.face_value,min_order=v.min_order
FROM (VALUES
 ('cheese','Extra queso en Burger Clásica','cmpp2l8pu003o1qplft3uodj7','mod_mgxtra_cmpp2l8pu003o1qplft3uodj7_queso',15::numeric,70::numeric),
 ('fries','Extra papas 150 g gratis','cmq5x6e1h00181tmmzzbckqjs',NULL,30,100),
 ('soda','Refresco 600 ml gratis','cmpp2qd9v00e11qpl5wnxc9ko',NULL,35,120),
 ('dessert','Rebanada de postre gratis','cmq5zox99000d1tp9d1x4fjt2',NULL,45,150),
 ('drinks','2x1 refrescos 600 ml','cmpp2qd9v00e11qpl5wnxc9ko',NULL,35,0),
 ('burger','Burger de Res Clásica gratis','cmpp2l8pu003o1qplft3uodj7',NULL,70,150)
) AS v(prize_id,label,menu_item_id,modifier_id,face_value,min_order)
JOIN public.menu_items m ON m.id=v.menu_item_id AND m."isAvailable"
LEFT JOIN public.modifiers mo ON mo.id=v.modifier_id AND mo."isAvailable"
WHERE p.campaign_id='master-conecta-initial' AND p.id=v.prize_id
 AND m."restaurantId"=p.restaurant_id
 AND (v.modifier_id IS NULL OR EXISTS (SELECT 1 FROM public.modifier_groups mg WHERE mg.id=mo."groupId" AND mg."menuItemId"=m.id));
UPDATE reward_private.prizes SET estimated_cost=30,min_order=150 WHERE campaign_id='master-conecta-initial' AND id='discount10';
UPDATE reward_private.prizes SET estimated_cost=45,min_order=200 WHERE campaign_id='master-conecta-initial' AND id='discount15';
-- Suggested pilot: up to 20 awarded coupons/day, 50 overall, MXN 1,000
-- face-value reservation. The owner must review the draft before enabling.
UPDATE reward_private.campaigns SET daily_limit=20,total_limit=50,budget=1000 WHERE id='master-conecta-initial' AND NOT enabled;
COMMIT;
