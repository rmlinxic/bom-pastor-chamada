-- Parent-facing class is the class at campaign release, before promotion.
-- Canonical students.class_name and attendance scope remain unchanged.
BEGIN;
CREATE TABLE public.rematricula_origin_classes (
 paroquia_id uuid NOT NULL REFERENCES public.paroquias(id),
 student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
 year integer NOT NULL CHECK(year BETWEEN 2020 AND 2200),
 class_name text NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(paroquia_id,student_id,year)
);
ALTER TABLE public.rematricula_origin_classes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rematricula_origin_classes FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.rematricula_origin_classes TO service_role;
GRANT SELECT ON public.rematricula_origin_classes TO authenticated;
CREATE POLICY coordinator_origin_classes_read ON public.rematricula_origin_classes FOR SELECT TO authenticated USING(public.can_manage_parish(paroquia_id));

CREATE FUNCTION public.capture_rematricula_origin_classes() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.is_open THEN
   -- Callers already serialize campaign changes on parish before student locks.
   PERFORM 1 FROM public.students WHERE paroquia_id=NEW.paroquia_id ORDER BY id FOR UPDATE;
   INSERT INTO public.rematricula_origin_classes(paroquia_id,student_id,year,class_name)
   SELECT NEW.paroquia_id,id,NEW.year,class_name FROM public.students WHERE paroquia_id=NEW.paroquia_id AND active
   ON CONFLICT(paroquia_id,student_id,year) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_rematricula_origin_classes AFTER INSERT OR UPDATE ON public.rematricula_campaigns FOR EACH ROW EXECUTE FUNCTION public.capture_rematricula_origin_classes();
-- Existing campaigns have no reliable historical class snapshot. Preserve the
-- current visible baseline; do not infer past classes by reversing promotion.
INSERT INTO public.rematricula_origin_classes(paroquia_id,student_id,year,class_name)
SELECT c.paroquia_id,s.id,c.year,s.class_name FROM public.rematricula_campaigns c JOIN public.students s ON s.paroquia_id=c.paroquia_id AND s.active WHERE c.is_open;

CREATE OR REPLACE FUNCTION public.save_rematricula_campaign(p_paroquia_id uuid,p_year integer,p_is_open boolean,p_payment_instructions text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT public.can_manage_parish(p_paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 PERFORM 1 FROM public.paroquias WHERE id=p_paroquia_id FOR UPDATE;
 IF p_is_open THEN UPDATE public.rematricula_campaigns SET is_open=false WHERE paroquia_id=p_paroquia_id AND year<>p_year AND is_open; END IF;
 INSERT INTO public.rematricula_campaigns(paroquia_id,year,is_open,payment_instructions) VALUES(p_paroquia_id,p_year,p_is_open,coalesce(p_payment_instructions,''))
 ON CONFLICT(paroquia_id,year) DO UPDATE SET is_open=excluded.is_open,payment_instructions=excluded.payment_instructions;
END $$;

ALTER FUNCTION public.close_catechetical_year(uuid,integer,jsonb,jsonb) RENAME TO close_catechetical_year_before_origin_snapshot;
REVOKE ALL ON FUNCTION public.close_catechetical_year_before_origin_snapshot(uuid,integer,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.close_catechetical_year(p_paroquia_id uuid,p_year integer,p_destinations jsonb,p_assignments jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_result jsonb;
BEGIN
 IF NOT public.can_manage_parish(p_paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF p_year IS NULL OR p_year NOT BETWEEN 2020 AND 2199 THEN RAISE EXCEPTION 'Ano inválido'; END IF;
 PERFORM 1 FROM public.paroquias WHERE id=p_paroquia_id FOR UPDATE;
 PERFORM 1 FROM public.students WHERE paroquia_id=p_paroquia_id ORDER BY id FOR UPDATE;
 INSERT INTO public.rematricula_origin_classes(paroquia_id,student_id,year,class_name)
 SELECT p_paroquia_id,id,p_year+1,class_name FROM public.students WHERE paroquia_id=p_paroquia_id AND active
 ON CONFLICT(paroquia_id,student_id,year) DO NOTHING;
 v_result:=public.close_catechetical_year_before_origin_snapshot(p_paroquia_id,p_year,p_destinations,p_assignments);
 RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.get_public_rematricula(p_student_id uuid,p_year integer DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('student_id',s.id,'name',s.name,'class_name',coalesce(o.class_name,s.class_name),'display_class',coalesce(o.class_name,s.class_name),'paroquia_id',s.paroquia_id,'year',c.year,'payment_instructions',c.payment_instructions,'fee_cents',c.fee_cents,'documents',public.rematricula_inventory_payload(s.id,s.class_name),
 'registration_status',CASE WHEN (s.rematriculado AND s.rematricula_ano=c.year) OR EXISTS(SELECT 1 FROM public.rematricula_requests r WHERE r.student_id=s.id AND r.year=c.year AND r.status='approved') THEN 'registered' WHEN EXISTS(SELECT 1 FROM public.rematricula_requests r WHERE r.student_id=s.id AND r.year=c.year AND r.status='submitted') THEN 'submitted' ELSE 'available' END) ORDER BY c.year DESC),'[]')
 FROM public.students s JOIN public.paroquias p ON p.id=s.paroquia_id AND p.ativa JOIN public.rematricula_campaigns c ON c.paroquia_id=s.paroquia_id AND c.is_open LEFT JOIN public.rematricula_origin_classes o ON o.paroquia_id=c.paroquia_id AND o.student_id=s.id AND o.year=c.year
 WHERE s.id=p_student_id AND s.active AND (p_year IS NULL OR c.year=p_year)
$$;
CREATE FUNCTION public.get_public_rematricula_students(p_paroquia_id uuid,p_class_name text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'class_name',coalesce(o.class_name,s.class_name),'display_class',coalesce(o.class_name,s.class_name),'year',c.year) ORDER BY s.name,s.id),'[]')
 FROM public.students s JOIN public.paroquias p ON p.id=s.paroquia_id AND p.ativa JOIN public.rematricula_campaigns c ON c.paroquia_id=s.paroquia_id AND c.is_open LEFT JOIN public.rematricula_origin_classes o ON o.paroquia_id=c.paroquia_id AND o.student_id=s.id AND o.year=c.year
 WHERE s.paroquia_id=p_paroquia_id AND s.active AND length(btrim(p_class_name)) BETWEEN 1 AND 200
 AND (coalesce(o.class_name,s.class_name)=btrim(p_class_name)
      OR starts_with(coalesce(o.class_name,s.class_name),btrim(p_class_name)||' '))
$$;
CREATE FUNCTION public.get_public_rematricula_classes(p_paroquia_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('class_name',q.class_name,'display_class',q.class_name) ORDER BY q.class_name),'[]') FROM (
 SELECT DISTINCT coalesce(o.class_name,s.class_name) class_name
 FROM public.students s JOIN public.paroquias p ON p.id=s.paroquia_id AND p.ativa JOIN public.rematricula_campaigns c ON c.paroquia_id=s.paroquia_id AND c.is_open LEFT JOIN public.rematricula_origin_classes o ON o.paroquia_id=c.paroquia_id AND o.student_id=s.id AND o.year=c.year
 WHERE s.paroquia_id=p_paroquia_id AND s.active AND btrim(coalesce(o.class_name,s.class_name)) <> ''
 ) q
$$;
REVOKE ALL ON FUNCTION public.capture_rematricula_origin_classes() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.close_catechetical_year(uuid,integer,jsonb,jsonb),public.get_public_rematricula_classes(uuid),public.get_public_rematricula_students(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.close_catechetical_year(uuid,integer,jsonb,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_rematricula_classes(uuid),public.get_public_rematricula_students(uuid,text) TO anon,authenticated;
COMMIT;
