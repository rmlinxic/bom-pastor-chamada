BEGIN;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS rematriculado boolean NOT NULL DEFAULT false;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS rematricula_ano integer CHECK(rematricula_ano BETWEEN 2020 AND 2200);
-- Only confirmed requests are historical evidence of enrollment.
UPDATE public.students s SET rematriculado=true,rematricula_ano=a.enrollment_year
FROM (SELECT student_id,max(year) AS enrollment_year FROM public.rematricula_requests WHERE status='approved' GROUP BY student_id) a
WHERE s.id=a.student_id AND (s.rematricula_ano IS NULL OR s.rematricula_ano<=a.enrollment_year);

CREATE FUNCTION public.guard_official_enrollment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (TG_OP='INSERT' AND (NEW.rematriculado OR NEW.rematricula_ano IS NOT NULL)) OR
 (TG_OP='UPDATE' AND (NEW.rematriculado IS DISTINCT FROM OLD.rematriculado OR NEW.rematricula_ano IS DISTINCT FROM OLD.rematricula_ano)) THEN
   IF auth.uid() IS NULL THEN
     IF coalesce(current_setting('role',true),'none') NOT IN ('none','postgres','service_role') THEN RAISE EXCEPTION 'Somente a coordenação pode alterar a matrícula'; END IF;
   ELSIF NOT public.can_manage_parish(NEW.paroquia_id) OR (TG_OP='UPDATE' AND NOT public.can_manage_parish(OLD.paroquia_id)) THEN
     RAISE EXCEPTION 'Somente a coordenação pode alterar a matrícula';
   END IF;
   IF TG_OP='UPDATE' AND OLD.rematricula_ano IS NOT NULL AND (NEW.rematricula_ano IS NULL OR NEW.rematricula_ano<OLD.rematricula_ano) THEN RAISE EXCEPTION 'A matrícula de ano posterior deve ser preservada'; END IF;
   IF NOT NEW.rematriculado AND EXISTS(SELECT 1 FROM public.rematricula_requests WHERE student_id=NEW.id AND year=NEW.rematricula_ano AND status='approved') THEN RAISE EXCEPTION 'Matrícula aprovada pela coordenação; o histórico deve ser preservado'; END IF;
   IF NEW.rematriculado AND NEW.rematricula_ano IS NULL THEN RAISE EXCEPTION 'Informe o ano da matrícula'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_official_enrollment BEFORE INSERT OR UPDATE ON public.students FOR EACH ROW EXECUTE FUNCTION public.guard_official_enrollment();
CREATE FUNCTION public.get_parish_rematricula_year(p_paroquia_id uuid) RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_year integer;
BEGIN
 IF NOT public.can_view_parish(p_paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 SELECT year INTO v_year FROM public.rematricula_campaigns WHERE paroquia_id=p_paroquia_id ORDER BY is_open DESC,year DESC LIMIT 1;
 IF v_year IS NULL THEN SELECT max(ano)+1 INTO v_year FROM public.anos_catequeticos WHERE paroquia_id=p_paroquia_id AND encerrado_em IS NOT NULL; END IF;
 RETURN v_year;
END $$;
CREATE FUNCTION public.set_student_rematricula(p_student_id uuid,p_year integer,p_enrolled boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.students WHERE id=p_student_id AND public.can_manage_parish(paroquia_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF p_year IS NULL OR p_enrolled IS NULL THEN RAISE EXCEPTION 'Informe o ano e a situação'; END IF;
 UPDATE public.students SET rematriculado=p_enrolled,rematricula_ano=p_year WHERE id=p_student_id;
END $$;
-- One invariant also covers RPCs from the previous migration and service imports.
CREATE FUNCTION public.guard_request_enrollment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.students;
BEGIN
 SELECT * INTO s FROM public.students WHERE id=NEW.student_id FOR UPDATE;
 IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('submitted','approved')) THEN
   IF s.rematricula_ano>NEW.year THEN RAISE EXCEPTION 'Solicitação de ano anterior à matrícula atual'; END IF;
   IF NEW.status IN ('draft','submitted') AND s.rematriculado AND s.rematricula_ano=NEW.year THEN RAISE EXCEPTION 'Catequizando já matriculado neste ano'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_request_enrollment BEFORE INSERT OR UPDATE ON public.rematricula_requests FOR EACH ROW EXECUTE FUNCTION public.guard_request_enrollment();
CREATE FUNCTION public.sync_approved_enrollment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status='approved' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
   UPDATE public.students SET rematriculado=true,rematricula_ano=NEW.year WHERE id=NEW.student_id AND (rematricula_ano IS NULL OR rematricula_ano<=NEW.year);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_approved_enrollment AFTER INSERT OR UPDATE ON public.rematricula_requests FOR EACH ROW EXECUTE FUNCTION public.sync_approved_enrollment();
CREATE OR REPLACE FUNCTION public.get_public_rematricula(p_student_id uuid,p_year integer DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('student_id',s.id,'name',s.name,'class_name',s.class_name,'paroquia_id',s.paroquia_id,'year',c.year,'payment_instructions',c.payment_instructions,'fee_cents',c.fee_cents,'documents',public.rematricula_inventory_payload(s.id,s.class_name),
 'registration_status',CASE WHEN (s.rematriculado AND s.rematricula_ano=c.year) OR EXISTS(SELECT 1 FROM public.rematricula_requests r WHERE r.student_id=s.id AND r.year=c.year AND r.status='approved') THEN 'registered' WHEN EXISTS(SELECT 1 FROM public.rematricula_requests r WHERE r.student_id=s.id AND r.year=c.year AND r.status='submitted') THEN 'submitted' ELSE 'available' END) ORDER BY c.year DESC),'[]')
 FROM public.students s JOIN public.paroquias p ON p.id=s.paroquia_id AND p.ativa JOIN public.rematricula_campaigns c ON c.paroquia_id=s.paroquia_id AND c.is_open WHERE s.id=p_student_id AND s.active AND (p_year IS NULL OR c.year=p_year)
$$;
-- Empty payment configuration must not initiate charge-related uploads.
CREATE FUNCTION public.guard_campaign_payment_on_draft() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.status IN ('draft','submitted') AND NOT EXISTS(SELECT 1 FROM public.rematricula_campaigns WHERE paroquia_id=NEW.paroquia_id AND year=NEW.year AND length(btrim(payment_instructions))>=3) THEN RAISE EXCEPTION 'Aguarde a coordenação informar os dados de pagamento'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_campaign_payment_on_draft BEFORE INSERT OR UPDATE ON public.rematricula_requests FOR EACH ROW EXECUTE FUNCTION public.guard_campaign_payment_on_draft();

CREATE FUNCTION public.close_catechetical_year(p_paroquia_id uuid,p_year integer,p_destinations jsonb,p_assignments jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.students; d record; a record; v_absences integer; v_months integer; v_since date; v_aptos integer:=0; v_pending integer:=0; v_payment text;
BEGIN
 IF NOT public.can_manage_parish(p_paroquia_id) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
 IF p_year IS NULL OR p_year NOT BETWEEN 2020 AND 2199 OR p_year>extract(year FROM current_date)::integer OR jsonb_typeof(p_destinations) IS DISTINCT FROM 'array' OR jsonb_typeof(p_assignments) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Planejamento inválido'; END IF;
 -- Serialize closing and campaign edits at the parish, before student locks.
 PERFORM 1 FROM public.paroquias WHERE id=p_paroquia_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.anos_catequeticos WHERE paroquia_id=p_paroquia_id AND ano=p_year AND encerrado_em IS NOT NULL) THEN RAISE EXCEPTION 'Este ano catequético já foi encerrado.'; END IF;
 IF EXISTS(SELECT 1 FROM public.anos_catequeticos WHERE paroquia_id=p_paroquia_id AND ((ano>p_year AND encerrado_em IS NOT NULL) OR (ano>p_year+1 AND ativo))) OR EXISTS(SELECT 1 FROM public.rematricula_campaigns WHERE paroquia_id=p_paroquia_id AND is_open AND year>p_year+1) THEN RAISE EXCEPTION 'Já existe um ano posterior em andamento ou encerrado'; END IF;
 PERFORM 1 FROM public.students WHERE paroquia_id=p_paroquia_id ORDER BY id FOR UPDATE;
 IF EXISTS (
   SELECT 1 FROM public.students
   WHERE paroquia_id=p_paroquia_id AND active AND ano_catequetico>p_year
 ) THEN
   RAISE EXCEPTION 'Há catequizandos vinculados a um ano posterior; confira o ano do encerramento';
 END IF;
 IF (SELECT count(*) FROM jsonb_to_recordset(p_destinations) x(student_id uuid))<>(SELECT count(*) FROM public.students WHERE paroquia_id=p_paroquia_id AND active) OR
 EXISTS(SELECT student_id FROM jsonb_to_recordset(p_destinations) x(student_id uuid) GROUP BY student_id HAVING count(*)<>1) OR
 EXISTS(SELECT 1 FROM jsonb_to_recordset(p_destinations) x(student_id uuid) LEFT JOIN public.students st ON st.id=x.student_id AND st.paroquia_id=p_paroquia_id AND st.active WHERE st.id IS NULL) THEN RAISE EXCEPTION 'Recarregue os alunos antes de encerrar o ano'; END IF;
 IF EXISTS(SELECT turma FROM jsonb_to_recordset(p_assignments) x(turma text,"catequistaId" text) GROUP BY turma HAVING count(*)>1) OR
 EXISTS(SELECT "catequistaId" FROM jsonb_to_recordset(p_assignments) x(turma text,"catequistaId" text) WHERE nullif("catequistaId",'') IS NOT NULL GROUP BY "catequistaId" HAVING count(*)>1) THEN RAISE EXCEPTION 'Atribuições duplicadas'; END IF;
 FOR a IN SELECT * FROM jsonb_to_recordset(p_assignments) x(turma text,"catequistaId" text) LOOP
   IF a.turma IS NULL OR length(btrim(a.turma)) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'Turma inválida'; END IF;
   IF nullif(a."catequistaId",'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.catequistas WHERE id=a."catequistaId"::uuid AND paroquia_id=p_paroquia_id AND active AND role='catequista') THEN RAISE EXCEPTION 'Catequista inválido'; END IF;
 END LOOP;
 FOR d IN SELECT * FROM jsonb_to_recordset(p_destinations) x(student_id uuid,destino_class_name text,destino_catequista_id uuid) LOOP
   IF d.destino_class_name IS NULL OR length(btrim(d.destino_class_name)) NOT BETWEEN 2 AND 100 OR NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(p_assignments) x(turma text,"catequistaId" text) WHERE turma=d.destino_class_name AND nullif("catequistaId",'')::uuid=d.destino_catequista_id) THEN RAISE EXCEPTION 'Destino sem catequista atribuído'; END IF;
   SELECT * INTO s FROM public.students WHERE id=d.student_id;
   SELECT count(*) FILTER(WHERE status='falta_nao_justificada'),min(date) INTO v_absences,v_since FROM public.attendance WHERE student_id=s.id AND date BETWEEN make_date(p_year,1,1) AND make_date(p_year,12,31);
   SELECT count(*) INTO v_months FROM generate_series(date_trunc('month',v_since)::date,least(date_trunc('month',current_date)::date,make_date(p_year,12,1)),interval '1 month') m WHERE NOT EXISTS(SELECT 1 FROM public.mass_attendance WHERE student_id=s.id AND date>=m AND date<m+interval '1 month');
   IF v_absences+v_months<=3 THEN
     UPDATE public.students SET class_name=d.destino_class_name,catequista_id=d.destino_catequista_id,ano_catequetico=p_year+1 WHERE id=s.id;
     v_aptos:=v_aptos+1;
   ELSE
     INSERT INTO public.promocoes_pendentes(student_id,paroquia_id,ano_catequetico,faltas_nao_justificadas,meses_sem_missa,score_faltas,destino_class_name,destino_catequista_id) VALUES(s.id,p_paroquia_id,p_year,v_absences,v_months,v_absences+v_months,d.destino_class_name,d.destino_catequista_id)
     ON CONFLICT(student_id,ano_catequetico) DO UPDATE SET faltas_nao_justificadas=excluded.faltas_nao_justificadas,meses_sem_missa=excluded.meses_sem_missa,score_faltas=excluded.score_faltas,destino_class_name=excluded.destino_class_name,destino_catequista_id=excluded.destino_catequista_id;
     v_pending:=v_pending+1;
   END IF;
 END LOOP;
 UPDATE public.catequistas c SET etapa=(SELECT x.turma FROM jsonb_to_recordset(p_assignments) x(turma text,"catequistaId" text) WHERE nullif(x."catequistaId",'')::uuid=c.id) WHERE c.paroquia_id=p_paroquia_id AND c.active AND c.role='catequista';
 UPDATE public.students SET rematriculado=false,rematricula_ano=p_year+1 WHERE paroquia_id=p_paroquia_id AND active AND (rematricula_ano IS NULL OR rematricula_ano<p_year+1);
 INSERT INTO public.anos_catequeticos(paroquia_id,ano,encerrado_em,ativo) VALUES(p_paroquia_id,p_year,now(),false) ON CONFLICT(paroquia_id,ano) DO UPDATE SET encerrado_em=now(),ativo=false;
 INSERT INTO public.anos_catequeticos(paroquia_id,ano,ativo) VALUES(p_paroquia_id,p_year+1,true) ON CONFLICT(paroquia_id,ano) DO NOTHING;
 SELECT payment_instructions INTO v_payment FROM public.rematricula_campaigns WHERE paroquia_id=p_paroquia_id AND year<=p_year+1 AND length(btrim(payment_instructions))>=3 ORDER BY (year=p_year+1) DESC,year DESC LIMIT 1;
 UPDATE public.rematricula_campaigns SET is_open=false WHERE paroquia_id=p_paroquia_id AND year<>p_year+1;
 INSERT INTO public.rematricula_campaigns(paroquia_id,year,is_open,payment_instructions) VALUES(p_paroquia_id,p_year+1,true,coalesce(v_payment,'')) ON CONFLICT(paroquia_id,year) DO UPDATE SET is_open=true,payment_instructions=CASE WHEN length(btrim(public.rematricula_campaigns.payment_instructions))>=3 THEN public.rematricula_campaigns.payment_instructions ELSE excluded.payment_instructions END;
 INSERT INTO public.activity_log(catequista_id,acao,detalhes) VALUES(public.current_catequista_id(),'encerramento_ano',jsonb_build_object('ano',p_year,'aptos',v_aptos,'pendentes',v_pending,'paroquia_id',p_paroquia_id,'atribuicoes',p_assignments));
 RETURN jsonb_build_object('aptos',v_aptos,'pendentes',v_pending);
END $$;
REVOKE ALL ON FUNCTION public.guard_official_enrollment(),public.guard_request_enrollment(),public.sync_approved_enrollment(),public.guard_campaign_payment_on_draft() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_parish_rematricula_year(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_parish_rematricula_year(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.set_student_rematricula(uuid,integer,boolean),public.close_catechetical_year(uuid,integer,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_student_rematricula(uuid,integer,boolean),public.close_catechetical_year(uuid,integer,jsonb,jsonb) TO authenticated;
COMMIT;
