-- ==========================================
-- 中文兔子洞冰山图 — 用户系统数据库迁移
-- 在 Supabase SQL Editor 中执行
--
-- ⚠️ 本文件后续改动（P0-6 / P1-12 / P1-14）需在 Supabase 重新执行一次。
--    涉及：batch_user_display 函数、comments_content_len 约束、
--    触发器 trg_comments_delete_likes。重复执行安全（IF NOT EXISTS / OR REPLACE）。
-- ==========================================

-- 1. 评论表 (comments) — 仅登录用户可发表（F25：取消匿名评论，服务端强制）
--    anon_name 列保留仅供历史匿名评论展示，新插入必须有 user_id。
CREATE TABLE IF NOT EXISTS comments (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id     TEXT NOT NULL,
  content     TEXT NOT NULL,
  anon_name   TEXT,                  -- 历史匿名显示名（仅存量数据），新插入不再使用
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_comments_item ON comments(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id);

-- P1-12: 内容长度约束（1-2000），防超长内容刷屏
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'comments_content_len') THEN
    ALTER TABLE comments ADD CONSTRAINT comments_content_len CHECK (char_length(content) BETWEEN 1 AND 2000);
  END IF;
END $$;

ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "comments_select" ON comments;
CREATE POLICY "comments_select" ON comments FOR SELECT USING (true);
-- F25：禁止匿名评论 —— 新插入必须 auth.uid() = user_id（anon key 直连 API 也无法绕过）。
-- 存量匿名行（user_id IS NULL）不受影响，仅停止新匿名写入。
DROP POLICY IF EXISTS "comments_insert" ON comments;
CREATE POLICY "comments_insert" ON comments FOR INSERT WITH CHECK (
  auth.uid() = user_id
);
DROP POLICY IF EXISTS "comments_delete" ON comments;
CREATE POLICY "comments_delete" ON comments FOR DELETE USING (
  auth.uid() = user_id
);

-- 2. 互动表 (interactions) — 点赞 + 收藏
CREATE TABLE IF NOT EXISTS interactions (
  user_id      UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  target_type  TEXT NOT NULL CHECK (target_type IN ('item', 'comment')),
  target_id    TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('like', 'favorite')),
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (user_id, target_type, target_id, type)
);

CREATE INDEX IF NOT EXISTS idx_interactions_target ON interactions(target_type, target_id, type);

ALTER TABLE interactions ENABLE ROW LEVEL SECURITY;
-- P0-审计（2026-08-16）：公开读收紧为仅本人 —— 原 USING (true) 允许任何人枚举全站
-- 点赞/收藏明细（user_id + target）。计数场景改走下方 interaction_counts RPC。
DROP POLICY IF EXISTS "interactions_select" ON interactions;
CREATE POLICY "interactions_select" ON interactions FOR SELECT USING (
  auth.uid() = user_id
);
-- 互动计数 RPC：SECURITY DEFINER + search_path 固定，匿名/登录调用方只拿分组聚合数，
-- 不接触任何 user_id 明细。target_id 为 TEXT（同时存字符串 item id 与数字 comment id）。
CREATE OR REPLACE FUNCTION interaction_counts(p_type TEXT, p_ids TEXT[])
RETURNS TABLE(target_id TEXT, cnt BIGINT)
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT target_id, count(*)::bigint
  FROM public.interactions
  WHERE type = p_type AND target_id = ANY(p_ids)
  GROUP BY target_id;
$$;
GRANT EXECUTE ON FUNCTION interaction_counts(TEXT, TEXT[]) TO anon, authenticated;
DROP POLICY IF EXISTS "interactions_insert" ON interactions;
CREATE POLICY "interactions_insert" ON interactions FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "interactions_delete" ON interactions;
CREATE POLICY "interactions_delete" ON interactions FOR DELETE USING (auth.uid() = user_id);

-- P1-14: 删除评论时级联清理其点赞行（interactions.target_id 为 TEXT，无法建 FK，用触发器兜底）
-- 注意：触发器以表属主身份执行，可绕过 RLS —— 应用层删除他人点赞行受 RLS 限制，必须靠这里清理。
CREATE OR REPLACE FUNCTION cleanup_comment_likes()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM interactions
  WHERE target_type = 'comment' AND target_id = OLD.id::text AND type = 'like';
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_comments_delete_likes ON comments;
CREATE TRIGGER trg_comments_delete_likes
AFTER DELETE ON comments
FOR EACH ROW EXECUTE FUNCTION cleanup_comment_likes();

-- 3. 用户显示名函数（单个 + 批量）
-- P0-审计（2026-08-16）：单行版与批量版对齐 —— 只返回有 display_name 的行（防邮箱前缀枚举）、
-- SET search_path = ''（防注入），并收回 anon/authenticated 执行权（前端仅用 batch_user_display）。
CREATE OR REPLACE FUNCTION user_display(uid UUID)
RETURNS TEXT LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT raw_user_meta_data->>'display_name'
  FROM auth.users
  WHERE id = uid AND raw_user_meta_data->>'display_name' IS NOT NULL;
$$;
REVOKE EXECUTE ON FUNCTION user_display(UUID) FROM anon, authenticated;

-- P0-6（需在 Supabase 重新执行）：
--   - 只返回设置了 display_name 的用户，未设昵称的用户不返回该行 →
--     避免匿名调用方通过 SPLIT_PART(email, '@', 1) 枚举邮箱前缀（SECURITY DEFINER + 无行过滤）。
--   - SET search_path = '' 防止 search_path 注入。
CREATE OR REPLACE FUNCTION batch_user_display(uids UUID[])
RETURNS TABLE(user_id UUID, display_name TEXT)
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = ''  -- 必须作为函数选项，不能放在函数体内
AS $$
  SELECT id, raw_user_meta_data->>'display_name'
  FROM auth.users
  WHERE id = ANY(uids) AND raw_user_meta_data->>'display_name' IS NOT NULL;
$$;

-- 反馈/订正（2026-09-12，2026-12-25 调整为分流策略）：
--   - 整站反馈（item_id = '__site__'）：纯匿名提交（user_id 强制置 NULL），单 IP 60 秒冷却、每日 3 条上限与匿名全局突发限流。
--   - 词条反馈（其余 item_id）：必须登录（auth.uid() IS NOT NULL，user_id 强制置为 auth.uid()）。
--   - changes 只收 title/desc/link/category/tags 的差异项（空对象 = 纯反馈 / 整站反馈 `__site__`）。
--   - 服务端统一强制校验字数上限、字段白名单、http(s) 链接协议与 10 分钟去重。
CREATE TABLE IF NOT EXISTS entry_feedback (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id TEXT NOT NULL,
  changes JSONB NOT NULL DEFAULT '{}',
  note TEXT NOT NULL DEFAULT '',
  user_id UUID REFERENCES auth.users ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open',
  applied BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 兼容已建旧表：放开 user_id 非空限制，使纯匿名行可存 NULL
ALTER TABLE entry_feedback ALTER COLUMN user_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_feedback_item ON entry_feedback (item_id);
CREATE INDEX IF NOT EXISTS idx_feedback_open ON entry_feedback (status) WHERE applied = false;
CREATE INDEX IF NOT EXISTS idx_feedback_created ON entry_feedback (created_at DESC);

-- 数据库约束（重复执行安全，NOT VALID 兼容历史存量行，同时对所有新写入/更新严格生效）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feedback_item_id_len') THEN
    ALTER TABLE entry_feedback ADD CONSTRAINT feedback_item_id_len CHECK (char_length(btrim(item_id)) BETWEEN 1 AND 64) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feedback_note_len') THEN
    ALTER TABLE entry_feedback ADD CONSTRAINT feedback_note_len CHECK (char_length(btrim(note)) BETWEEN 1 AND 1000) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feedback_changes_obj') THEN
    ALTER TABLE entry_feedback ADD CONSTRAINT feedback_changes_obj CHECK (
      jsonb_typeof(changes) = 'object'
      AND octet_length(changes::text) <= 2000
      AND char_length(note) + octet_length(changes::text) <= 2500
    ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'feedback_status_check') THEN
    ALTER TABLE entry_feedback ADD CONSTRAINT feedback_status_check CHECK (status IN ('open', 'accepted', 'rejected')) NOT VALID;
  END IF;
END $$;

-- 私有速率限制表：启用 RLS 且不开放任何公开策略，仅由 SECURITY DEFINER 触发器读写
CREATE TABLE IF NOT EXISTS entry_feedback_rate_limits (
  bucket_key   TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  hits         INT NOT NULL DEFAULT 0,
  last_submit  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE entry_feedback_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE entry_feedback_rate_limits FROM anon, authenticated;

-- 服务端防刷与鉴权触发器：
--   - 整站反馈（__site__）：纯匿名置 NULL + 60 秒冷却 / 每日 3 条 / 全局突发保护
--   - 词条反馈（其余 item_id）：强制要求登录并绑定 auth.uid()
--   - 公共校验：字段白名单 / 链接协议 / 10 分钟去重
CREATE OR REPLACE FUNCTION enforce_entry_feedback_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_is_site     BOOLEAN;
  v_headers     JSONB := '{}'::jsonb;
  v_ip          TEXT := '';
  v_ip_bucket   TEXT;
  v_keys_ok     BOOLEAN := true;
  v_link        TEXT := '';
  v_row         public.entry_feedback_rate_limits%ROWTYPE;
BEGIN
  NEW.item_id := pg_catalog.btrim(COALESCE(NEW.item_id, ''));
  NEW.note := pg_catalog.btrim(COALESCE(NEW.note, ''));
  NEW.changes := COALESCE(NEW.changes, '{}'::jsonb);
  NEW.status := 'open';
  NEW.applied := false;

  v_is_site := (NEW.item_id = '__site__');
  IF v_is_site THEN
    NEW.user_id := NULL;
  ELSE
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'login required' USING ERRCODE = 'P0001';
    END IF;
    NEW.user_id := auth.uid();
  END IF;

  IF pg_catalog.char_length(NEW.item_id) < 1 OR pg_catalog.char_length(NEW.item_id) > 64 THEN
    RAISE EXCEPTION 'invalid item_id' USING ERRCODE = 'P0001';
  END IF;
  IF pg_catalog.char_length(NEW.note) < 1 OR pg_catalog.char_length(NEW.note) > 1000 THEN
    RAISE EXCEPTION 'invalid note length' USING ERRCODE = 'P0001';
  END IF;
  IF pg_catalog.jsonb_typeof(NEW.changes) <> 'object'
     OR pg_catalog.octet_length(NEW.changes::text) > 2000
     OR pg_catalog.char_length(NEW.note) + pg_catalog.octet_length(NEW.changes::text) > 2500 THEN
    RAISE EXCEPTION 'feedback payload too large' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(pg_catalog.bool_and(k IN ('title', 'desc', 'link', 'category', 'tags')), true)
  INTO v_keys_ok
  FROM pg_catalog.jsonb_object_keys(NEW.changes) AS t(k);
  IF NOT v_keys_ok THEN
    RAISE EXCEPTION 'unsupported feedback field' USING ERRCODE = 'P0001';
  END IF;

  v_link := pg_catalog.btrim(COALESCE(NEW.changes->>'link', ''));
  IF v_link <> '' AND v_link !~* '^https?://' THEN
    RAISE EXCEPTION 'invalid link protocol' USING ERRCODE = 'P0001';
  END IF;

  -- 10 分钟内同词条完全相同说明拦截重复连点
  IF EXISTS (
    SELECT 1 FROM public.entry_feedback
    WHERE item_id = NEW.item_id
      AND note = NEW.note
      AND created_at > v_now - interval '10 minutes'
  ) THEN
    RAISE EXCEPTION 'duplicate feedback' USING ERRCODE = 'P0001';
  END IF;

  -- 仅匿名站点反馈执行单 IP 冷却、每日 3 条与全局突发限流；已登录词条纠错不受匿名配额限制
  IF NOT v_is_site THEN
    RETURN NEW;
  END IF;

  -- 清理过期限流桶，保持小表体积
  DELETE FROM public.entry_feedback_rate_limits
  WHERE window_start < v_now - interval '7 days';

  -- 解析请求头 IP（单向哈希不落明文）
  BEGIN
    v_headers := COALESCE(NULLIF(pg_catalog.current_setting('request.headers', true), ''), '{}')::jsonb;
  EXCEPTION WHEN OTHERS THEN
    v_headers := '{}'::jsonb;
  END;
  v_ip := COALESCE(
    NULLIF(pg_catalog.btrim(v_headers->>'cf-connecting-ip'), ''),
    NULLIF(pg_catalog.btrim(pg_catalog.split_part(COALESCE(v_headers->>'x-forwarded-for', ''), ',', 1)), ''),
    NULLIF(pg_catalog.btrim(v_headers->>'x-real-ip'), ''),
    'unknown'
  );
  v_ip_bucket := 'ip:' || pg_catalog.md5('iceberg-fb-v1:' || pg_catalog.lower(v_ip));

  -- 单 IP：60 秒冷却 + 每 24 小时最多 3 条
  INSERT INTO public.entry_feedback_rate_limits (bucket_key, window_start, hits, last_submit)
  VALUES (v_ip_bucket, v_now, 0, v_now - interval '1 day')
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.entry_feedback_rate_limits
  WHERE bucket_key = v_ip_bucket
  FOR UPDATE;

  IF v_row.hits > 0 AND v_row.last_submit > v_now - interval '60 seconds' THEN
    RAISE EXCEPTION 'rate limit: cooldown' USING ERRCODE = 'P0001';
  END IF;
  IF v_row.window_start < v_now - interval '24 hours' THEN
    UPDATE public.entry_feedback_rate_limits
    SET window_start = v_now, hits = 1, last_submit = v_now
    WHERE bucket_key = v_ip_bucket;
  ELSIF v_row.hits >= 3 THEN
    RAISE EXCEPTION 'rate limit: daily limit' USING ERRCODE = 'P0001';
  ELSE
    UPDATE public.entry_feedback_rate_limits
    SET hits = hits + 1, last_submit = v_now
    WHERE bucket_key = v_ip_bucket;
  END IF;

  -- 全站防刷兜底：每小时最多 30 条匿名反馈
  INSERT INTO public.entry_feedback_rate_limits (bucket_key, window_start, hits, last_submit)
  VALUES ('anon-global', v_now, 0, v_now - interval '1 day')
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.entry_feedback_rate_limits
  WHERE bucket_key = 'anon-global'
  FOR UPDATE;

  IF v_row.window_start < v_now - interval '1 hour' THEN
    UPDATE public.entry_feedback_rate_limits
    SET window_start = v_now, hits = 1, last_submit = v_now
    WHERE bucket_key = 'anon-global';
  ELSIF v_row.hits >= 30 THEN
    RAISE EXCEPTION 'rate limit: global burst' USING ERRCODE = 'P0001';
  ELSE
    UPDATE public.entry_feedback_rate_limits
    SET hits = hits + 1, last_submit = v_now
    WHERE bucket_key = 'anon-global';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_entry_feedback_limits ON entry_feedback;
CREATE TRIGGER trg_entry_feedback_limits
BEFORE INSERT ON entry_feedback
FOR EACH ROW EXECUTE FUNCTION enforce_entry_feedback_limits();

ALTER TABLE entry_feedback ENABLE ROW LEVEL SECURITY;
-- 公开读（仅用于本地审核工作台，前端不展示处理进度）
DROP POLICY IF EXISTS "feedback_select" ON entry_feedback;
CREATE POLICY "feedback_select" ON entry_feedback FOR SELECT USING (true);
-- 分流写入：站点反馈允许纯匿名（user_id IS NULL）；词条反馈必须已登录且 user_id = auth.uid()
DROP POLICY IF EXISTS "feedback_insert" ON entry_feedback;
CREATE POLICY "feedback_insert" ON entry_feedback FOR INSERT WITH CHECK (
  status = 'open'
  AND applied = false
  AND (
    (item_id = '__site__' AND user_id IS NULL)
    OR (item_id <> '__site__' AND auth.uid() IS NOT NULL AND user_id = auth.uid())
  )
);
-- 匿名站点反馈禁止客户端删除；已登录用户可撤回自己的词条反馈
DROP POLICY IF EXISTS "feedback_delete" ON entry_feedback;
CREATE POLICY "feedback_delete" ON entry_feedback FOR DELETE USING (
  auth.uid() IS NOT NULL AND user_id = auth.uid()
);
