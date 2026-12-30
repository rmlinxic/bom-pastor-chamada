-- Rematrícula: public capability-based drafts, staff-reviewed final decisions.
-- Legacy checklist booleans are deliberately NOT imported as verified facts.
BEGIN;
CREATE TABLE public.rematricula_campaigns (
 paroquia_id uuid NOT NULL REFERENCES public.paroquias(id), year integer NOT NULL CHECK(year BETWEEN 2020 AND 2200),
 is_open boolean NOT NULL DEFAULT false, payment_instructions text NOT NULL DEFAULT '' CHECK(length(payment_instructions)<=4000),
 fee_cents integer NOT NULL DEFAULT 10000 CHECK(fee_cents=10000), PRIMARY KEY(paroquia_id,year)
);
CREATE UNIQUE INDEX rematricula_one_open_campaign
 ON public.rematricula_campaigns(paroquia_id) WHERE is_open;
CREATE TABLE public.rematricula_document_inventory (
 student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
 document_key text NOT NULL CHECK(document_key IN ('batismo','endereco','crisma_padrinho','primeira_comunhao')),
 status text NOT NULL CHECK(status IN ('unknown','verified','missing')),
 updated_by uuid NOT NULL REFERENCES auth.users(id), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(student_id,document_key)
);
CREATE TABLE public.rematricula_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), student_id uuid NOT NULL REFERENCES public.students(id),
 paroquia_id uuid NOT NULL, year integer NOT NULL, upload_token text NOT NULL, expires_at timestamptz NOT NULL DEFAULT now()+interval '2 hours',
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','needs_changes','approved')),
 form_data jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(form_data)='object' AND octet_length(form_data::text)<=20000),
 review_note text, reviewed_by uuid REFERENCES auth.users(id), reviewed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz,
 FOREIGN KEY(paroquia_id,year) REFERENCES public.rematricula_campaigns(paroquia_id,year)
);
CREATE TABLE public.rematricula_attachments (
 request_id uuid NOT NULL REFERENCES public.rematricula_requests(id) ON DELETE CASCADE,
 document_key text NOT NULL CHECK(document_key IN ('batismo','endereco','crisma_padrinho','primeira_comunhao','comprovante_pagamento')),
 storage_path text NOT NULL UNIQUE, review_status text NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','accepted','rejected')),
 reviewed_by uuid REFERENCES auth.users(id), reviewed_at timestamptz,
 PRIMARY KEY(request_id,document_key)
);
CREATE UNIQUE INDEX rematricula_one_pending_or_approved ON public.rematricula_requests(student_id,year) WHERE status IN ('submitted','approved');
CREATE INDEX ON public.rematricula_requests(paroquia_id,status);
CREATE INDEX ON public.rematricula_requests(student_id,created_at);
CREATE INDEX ON public.rematricula_requests(paroquia_id,created_at);

CREATE FUNCTION public.rematricula_document_keys(p_class text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE WHEN lower(p_class) LIKE '%crisma%' THEN ARRAY['batismo','endereco','crisma_padrinho','primeira_comunhao']
 WHEN lower(p_class) LIKE '%quarta%' OR p_class LIKE '%4%' THEN ARRAY['batismo','endereco'] ELSE ARRAY[]::text[] END
$$;
CREATE FUNCTION public.rematricula_inventory_payload(p_student_id uuid, p_class_name text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(
   jsonb_agg(jsonb_build_object('key', keys.key, 'status', coalesce(i.status, 'unknown')) ORDER BY keys.key),
   '[]'::jsonb
 )
 FROM (
   SELECT unnest(public.rematricula_document_keys(p_class_name)) AS key
   UNION
   SELECT document_key FROM public.rematricula_document_inventory WHERE student_id = p_student_id
 ) keys
 LEFT JOIN public.rematricula_document_inventory i
   ON i.student_id = p_student_id AND i.document_key = keys.key
$$;
REVOKE ALL ON FUNCTION public.rematricula_inventory_payload(uuid,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.get_rematricula_inventory(p_student_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_student public.students;
BEGIN
 SELECT * INTO v_student FROM public.students WHERE id = p_student_id;
 IF NOT FOUND OR NOT public.can_manage_parish(v_student.paroquia_id) THEN
   RAISE EXCEPTION 'Acesso negado';
 END IF;
 RETURN public.rematricula_inventory_payload(v_student.id, v_student.class_name);
END $$;

CREATE FUNCTION public.save_rematricula_campaign(
 p_paroquia_id uuid, p_year integer, p_is_open boolean, p_payment_instructions text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.can_manage_parish(p_paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF p_is_open AND length(btrim(coalesce(p_payment_instructions, ''))) < 3 THEN
   RAISE EXCEPTION 'Informe as instruções de pagamento';
 END IF;

 -- Serialize campaign changes in each parish, including the first campaign.
 PERFORM 1 FROM public.paroquias WHERE id = p_paroquia_id FOR UPDATE;
 IF p_is_open THEN
   UPDATE public.rematricula_campaigns SET is_open = false
   WHERE paroquia_id = p_paroquia_id AND year <> p_year AND is_open;
 END IF;
 INSERT INTO public.rematricula_campaigns(paroquia_id, year, is_open, payment_instructions)
 VALUES (p_paroquia_id, p_year, p_is_open, p_payment_instructions)
 ON CONFLICT (paroquia_id, year) DO UPDATE
 SET is_open = excluded.is_open, payment_instructions = excluded.payment_instructions;
END $$;
CREATE FUNCTION public.set_rematricula_document_status(p_student_id uuid,p_document_key text,p_status text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.students WHERE id=p_student_id AND public.can_manage_parish(paroquia_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 INSERT INTO public.rematricula_document_inventory(student_id,document_key,status,updated_by) VALUES(p_student_id,p_document_key,p_status,auth.uid())
 ON CONFLICT(student_id,document_key) DO UPDATE SET status=excluded.status,updated_by=auth.uid(),updated_at=now();
END $$;
CREATE FUNCTION public.get_public_rematricula(p_student_id uuid, p_year integer DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'student_id', s.id, 'name', s.name, 'class_name', s.class_name, 'paroquia_id', s.paroquia_id,
   'year', c.year, 'payment_instructions', c.payment_instructions, 'fee_cents', c.fee_cents,
   'documents', public.rematricula_inventory_payload(s.id, s.class_name)
 ) ORDER BY c.year DESC), '[]'::jsonb)
 FROM public.students s
 JOIN public.paroquias p ON p.id = s.paroquia_id AND p.ativa
 JOIN public.rematricula_campaigns c ON c.paroquia_id = s.paroquia_id AND c.is_open
 WHERE s.id = p_student_id AND s.active AND (p_year IS NULL OR c.year = p_year)
$$;

CREATE FUNCTION public.begin_public_rematricula(
 p_student_id uuid, p_year integer, p_trap text DEFAULT ''
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_student public.students;
 v_id uuid;
 v_token text;
BEGIN
 IF coalesce(p_trap, '') <> '' THEN RAISE EXCEPTION 'Solicitação indisponível'; END IF;
 SELECT * INTO v_student FROM public.students WHERE id = p_student_id FOR UPDATE;
 IF NOT FOUND OR v_student.active IS NOT TRUE OR NOT EXISTS (
   SELECT 1 FROM public.paroquias WHERE id = v_student.paroquia_id AND ativa
 ) OR NOT EXISTS (
   SELECT 1 FROM public.rematricula_campaigns
   WHERE paroquia_id = v_student.paroquia_id AND year = p_year AND is_open
 ) THEN
   RAISE EXCEPTION 'Solicitação indisponível';
 END IF;
 IF EXISTS (
   SELECT 1 FROM public.rematricula_requests
   WHERE student_id = p_student_id AND year = p_year AND status IN ('submitted', 'approved')
 ) THEN
   RAISE EXCEPTION 'Já existe uma solicitação para este catequizando. Procure a coordenação.';
 END IF;

 -- Count accepted draft starts atomically, without collecting IP addresses.
 PERFORM pg_advisory_xact_lock(hashtextextended('rematricula:' || v_student.paroquia_id::text, 0));
 IF (
   SELECT count(*) FROM public.rematricula_requests
   WHERE student_id = p_student_id AND created_at > now() - interval '1 hour'
 ) >= 4 OR (
   SELECT count(*) FROM public.rematricula_requests
   WHERE paroquia_id = v_student.paroquia_id AND created_at > now() - interval '10 minutes'
 ) >= 80 THEN
   RAISE EXCEPTION 'Limite temporário de tentativas atingido. Aguarde antes de tentar novamente.';
 END IF;

 v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
 INSERT INTO public.rematricula_requests(student_id, paroquia_id, year, upload_token)
 VALUES (p_student_id, v_student.paroquia_id, p_year, v_token)
 RETURNING id INTO v_id;
 RETURN jsonb_build_object('id', v_id, 'upload_token', v_token);
END $$;
-- Capability is an unguessable token, expires in two hours, and permits INSERT only.
CREATE FUNCTION public.can_write_rematricula_object(p_name text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 r public.rematricula_requests;
 v_key text;
BEGIN
 IF p_name IS NULL OR p_name !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{64}/(batismo|endereco|crisma_padrinho|primeira_comunhao|comprovante_pagamento)\.pdf$' THEN
   RETURN false;
 END IF;
 SELECT * INTO r FROM public.rematricula_requests
 WHERE id = split_part(p_name, '/', 1)::uuid
   AND upload_token = split_part(p_name, '/', 2)
   AND status = 'draft'
   AND expires_at > now()
 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;

 v_key := split_part(split_part(p_name, '/', 3), '.', 1);
 RETURN EXISTS (
   SELECT 1 FROM public.students s
   JOIN public.paroquias p ON p.id = s.paroquia_id AND p.ativa
   JOIN public.rematricula_campaigns c ON c.paroquia_id = s.paroquia_id AND c.year = r.year AND c.is_open
   WHERE s.id = r.student_id AND s.paroquia_id = r.paroquia_id AND s.active
     AND (
       v_key = 'comprovante_pagamento'
       OR EXISTS (
         SELECT 1
         FROM public.rematricula_document_inventory i
         WHERE i.student_id = s.id AND i.document_key = v_key AND i.status = 'missing'
       )
     )
 );
END $$;
CREATE FUNCTION public.can_read_rematricula_object(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.rematricula_attachments a
   JOIN public.rematricula_requests r ON r.id = a.request_id
   WHERE a.storage_path = p_name AND public.can_manage_parish(r.paroquia_id)
 )
$$;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES('rematricula-private','rematricula-private',false,10485760,ARRAY['application/pdf']);
CREATE POLICY rematricula_upload ON storage.objects FOR INSERT TO anon,authenticated WITH CHECK(bucket_id='rematricula-private' AND public.can_write_rematricula_object(name));
CREATE POLICY rematricula_read ON storage.objects FOR SELECT TO authenticated USING(bucket_id='rematricula-private' AND public.can_read_rematricula_object(name));
-- Restrictive guards protect against pre-existing broad permissive storage policies.
CREATE POLICY rematricula_private_select_guard ON storage.objects AS RESTRICTIVE FOR SELECT TO anon,authenticated
 USING(bucket_id<>'rematricula-private' OR (auth.uid() IS NOT NULL AND public.can_read_rematricula_object(name)));
CREATE POLICY rematricula_private_insert_guard ON storage.objects AS RESTRICTIVE FOR INSERT TO anon,authenticated
 WITH CHECK(bucket_id<>'rematricula-private' OR public.can_write_rematricula_object(name));
CREATE POLICY rematricula_private_delete_guard ON storage.objects AS RESTRICTIVE FOR DELETE TO anon,authenticated USING(bucket_id<>'rematricula-private');
CREATE POLICY rematricula_private_update_guard ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated USING(bucket_id<>'rematricula-private') WITH CHECK(bucket_id<>'rematricula-private');

CREATE FUNCTION public.submit_public_rematricula(p_request_id uuid,p_upload_token text,p_form_data jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 r public.rematricula_requests;
 v_class_name text;
 d record;
 v_keys text[] := ARRAY['comprovante_pagamento'];
 v_key text;
 v_path text;
BEGIN
 SELECT * INTO r FROM public.rematricula_requests WHERE id=p_request_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 PERFORM 1 FROM public.students WHERE id=r.student_id FOR UPDATE;
 SELECT * INTO r FROM public.rematricula_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND OR r.upload_token IS DISTINCT FROM p_upload_token THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF r.status IN ('submitted', 'approved') THEN RETURN; END IF;
 IF r.status<>'draft' OR r.expires_at<=now() THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 SELECT class_name INTO v_class_name FROM public.students
 WHERE id = r.student_id AND active AND paroquia_id = r.paroquia_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Catequizando inativo'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.paroquias WHERE id=r.paroquia_id AND ativa) OR NOT EXISTS(SELECT 1 FROM public.rematricula_campaigns WHERE paroquia_id=r.paroquia_id AND year=r.year AND is_open) THEN RAISE EXCEPTION 'Rematrícula encerrada'; END IF;
 IF jsonb_typeof(p_form_data) IS DISTINCT FROM 'object'
   OR jsonb_typeof(p_form_data->'parent_name') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p_form_data->'phone') IS DISTINCT FROM 'string'
   OR length(btrim(p_form_data->>'parent_name')) NOT BETWEEN 2 AND 120
   OR length(regexp_replace(p_form_data->>'phone', '[^0-9]', '', 'g')) NOT BETWEEN 10 AND 15 THEN
   RAISE EXCEPTION 'Informe responsável e telefone válidos';
 END IF;
 IF p_form_data->'consent' IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION 'Confirme o envio dos dados para análise da coordenação';
 END IF;
 IF EXISTS (
   SELECT 1 FROM public.rematricula_requests
   WHERE student_id = r.student_id AND year = r.year AND status IN ('submitted', 'approved')
 ) THEN
   RAISE EXCEPTION 'Já existe uma solicitação para este catequizando. Procure a coordenação.';
 END IF;
 FOR d IN SELECT * FROM jsonb_to_recordset(public.rematricula_inventory_payload(r.student_id, v_class_name)) AS x(key text,status text) LOOP
   IF d.status='unknown' THEN RAISE EXCEPTION 'A coordenação deve conferir o inventário de documentos antes do envio'; END IF;
   IF d.status='missing' THEN v_keys:=array_append(v_keys,d.key); END IF;
 END LOOP;
 DELETE FROM public.rematricula_attachments WHERE request_id=r.id;
 FOREACH v_key IN ARRAY v_keys LOOP
   v_path:=r.id::text||'/'||r.upload_token||'/'||v_key||'.pdf';
   IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='rematricula-private' AND name=v_path AND metadata->>'mimetype'='application/pdf' AND (metadata->>'size')::bigint BETWEEN 1 AND 10485760) THEN RAISE EXCEPTION 'Anexe o PDF obrigatório: %',v_key; END IF;
   INSERT INTO public.rematricula_attachments(request_id,document_key,storage_path) VALUES(r.id,v_key,v_path);
 END LOOP;
 UPDATE public.rematricula_requests
 SET status = 'submitted',
     form_data = jsonb_build_object(
       'parent_name', btrim(p_form_data->>'parent_name'),
       'phone', regexp_replace(p_form_data->>'phone', '[^0-9]', '', 'g'),
       'address', left(coalesce(p_form_data->>'address', ''), 300),
       'notes', left(coalesce(p_form_data->>'notes', ''), 1000),
       'consent', true
     ),
     submitted_at = now()
 WHERE id = r.id;
END $$;
CREATE FUNCTION public.review_rematricula_attachment(p_request_id uuid,p_document_key text,p_accepted boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.rematricula_requests;
BEGIN
 SELECT * INTO r FROM public.rematricula_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND OR r.status<>'submitted' OR NOT public.can_manage_parish(r.paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 UPDATE public.rematricula_attachments SET review_status=CASE WHEN p_accepted THEN 'accepted' ELSE 'rejected' END,reviewed_by=auth.uid(),reviewed_at=now() WHERE request_id=r.id AND document_key=p_document_key;
 IF NOT FOUND THEN RAISE EXCEPTION 'Anexo não encontrado'; END IF;
END $$;
CREATE FUNCTION public.decide_rematricula(p_request_id uuid,p_approve boolean,p_note text DEFAULT '') RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.rematricula_requests; d record;
BEGIN
 SELECT * INTO r FROM public.rematricula_requests WHERE id=p_request_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 PERFORM 1 FROM public.students WHERE id=r.student_id FOR UPDATE;
 SELECT * INTO r FROM public.rematricula_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND OR r.status<>'submitted' OR NOT public.can_manage_parish(r.paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF p_approve THEN
   PERFORM 1 FROM public.students WHERE id=r.student_id AND paroquia_id=r.paroquia_id AND active FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Catequizando inativo ou paróquia alterada; revise a solicitação'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.rematricula_attachments WHERE request_id=r.id AND document_key='comprovante_pagamento' AND review_status='accepted') OR EXISTS(SELECT 1 FROM public.rematricula_attachments WHERE request_id=r.id AND review_status<>'accepted') THEN RAISE EXCEPTION 'Revise e aceite todos os PDFs antes de aprovar'; END IF;
   FOR d IN SELECT * FROM jsonb_to_recordset(public.get_rematricula_inventory(r.student_id)) AS x(key text,status text) LOOP
     IF d.status='unknown' OR (d.status='missing' AND NOT EXISTS(SELECT 1 FROM public.rematricula_attachments WHERE request_id=r.id AND document_key=d.key AND review_status='accepted')) THEN RAISE EXCEPTION 'Documentação ainda pendente'; END IF;
   END LOOP;
   INSERT INTO public.rematricula_document_inventory(student_id,document_key,status,updated_by)
   SELECT r.student_id,document_key,'verified',auth.uid() FROM public.rematricula_attachments WHERE request_id=r.id AND document_key<>'comprovante_pagamento'
   ON CONFLICT(student_id,document_key) DO UPDATE SET status='verified',updated_by=auth.uid(),updated_at=now();
 ELSIF length(btrim(coalesce(p_note,'')))<3 THEN RAISE EXCEPTION 'Explique os ajustes necessários'; END IF;
 UPDATE public.rematricula_requests SET status=CASE WHEN p_approve THEN 'approved' ELSE 'needs_changes' END,review_note=left(p_note,4000),reviewed_by=auth.uid(),reviewed_at=now() WHERE id=r.id;
END $$;
CREATE FUNCTION public.get_rematricula_queue() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg((to_jsonb(r)-'upload_token')||jsonb_build_object('name',s.name,'class_name',s.class_name,'documents',CASE WHEN s.paroquia_id=r.paroquia_id THEN public.get_rematricula_inventory(s.id) ELSE '[]'::jsonb END,'attachments',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.rematricula_attachments a WHERE a.request_id=r.id)) ORDER BY r.submitted_at),'[]')
 FROM public.rematricula_requests r JOIN public.students s ON s.id=r.student_id WHERE r.status<>'draft' AND public.can_manage_parish(r.paroquia_id)
$$;
DO $$ DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['rematricula_campaigns','rematricula_document_inventory','rematricula_requests','rematricula_attachments'] LOOP
 EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
 EXECUTE format('GRANT SELECT ON public.%I TO authenticated',t);
 EXECUTE format('GRANT ALL ON public.%I TO service_role',t);
 END LOOP;
END $$;
CREATE POLICY campaigns_read ON public.rematricula_campaigns FOR SELECT TO authenticated USING(public.can_manage_parish(paroquia_id));
CREATE POLICY inventory_read ON public.rematricula_document_inventory FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM public.students WHERE id=student_id AND public.can_manage_parish(paroquia_id)));
CREATE POLICY requests_read ON public.rematricula_requests FOR SELECT TO authenticated USING(public.can_manage_parish(paroquia_id));
CREATE POLICY attachments_read ON public.rematricula_attachments FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM public.rematricula_requests r WHERE r.id=request_id AND public.can_manage_parish(r.paroquia_id)));
-- Anonymous roles receive only safe public context, capability issuance/submission,
-- and storage policy helpers. All coordinator writes remain authenticated/scoped.
DO $$ DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid::regprocedure sig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('rematricula_document_keys','get_rematricula_inventory','save_rematricula_campaign','set_rematricula_document_status','get_public_rematricula','begin_public_rematricula','can_write_rematricula_object','can_read_rematricula_object','submit_public_rematricula','review_rematricula_attachment','decide_rematricula','get_rematricula_queue') LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.sig);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated',f.sig);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.get_public_rematricula(uuid,integer),public.begin_public_rematricula(uuid,integer,text),public.submit_public_rematricula(uuid,text,jsonb),public.can_write_rematricula_object(text),public.can_read_rematricula_object(text) TO anon;
-- Expired/abandoned drafts and uploads must be cleaned through the Storage API
-- by a privileged maintenance process; never delete storage.objects directly.
COMMIT;
