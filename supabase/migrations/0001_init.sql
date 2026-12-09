-- 超派健身聚樂館 會員關懷系統：Supabase 資料表（PRD v1.0 TECH-02、DATA-11～13、CON-07、PERM-05）
-- 技術說明：所有表都開 RLS 且不開放 anon／authenticated 直接讀寫；只有伺服器（Cloud Run）用 secret key 存取。
-- 店長只能看自己分館（PERM-02）由伺服器端控管。

-- DATA-11 原始快照：檔案本體存 Storage bucket「snapshots」，這裡記清單。快照保存 2 個月。
create table if not exists snapshot_files (
  snapshot_date date not null,
  file_name     text not null,
  size          integer,
  uploaded_at   timestamptz not null default now(),
  primary key (snapshot_date, file_name)
);

-- DATA-12 每日判斷表：每位會員每個判斷日一列。judge＝判斷段（產生後不改），fill＝回填段（程式補）
create table if not exists judgment_days (
  judge_date  date primary key,
  meta        jsonb not null,           -- 使用的快照日期、是否「依規則重算」、未上傳補產生等（DATA-11、DATA-14）
  created_at  timestamptz not null default now()
);
create table if not exists judgments (
  judge_date  date not null references judgment_days(judge_date),
  member_id   text not null,
  branch      text not null,
  row_no      integer not null,
  judge       jsonb not null,
  fill        jsonb not null default '{}'::jsonb,
  primary key (judge_date, member_id)
);
create index if not exists judgments_branch on judgments (judge_date, branch);

-- 判斷段產生後不可修改（DATA-12、AC-16）：資料庫層直接擋
create or replace function forbid_judge_update() returns trigger language plpgsql as $$
begin
  if new.judge is distinct from old.judge or new.judge_date <> old.judge_date or new.member_id <> old.member_id then
    raise exception '每日判斷表的判斷段產生後不可修改（PRD DATA-12）';
  end if;
  return new;
end $$;
drop trigger if exists judgments_judge_immutable on judgments;
create trigger judgments_judge_immutable before update on judgments
  for each row execute function forbid_judge_update();

-- 回填段合併（程式寫入）
create or replace function merge_fill(p_date date, p_member text, p_patch jsonb) returns void
language sql as $$
  update judgments set fill = fill || p_patch where judge_date = p_date and member_id = p_member;
$$;

-- DATA-13 發送紀錄：欄位沿用 發送紀錄_1001-1031.csv（SEND-02），七天限制與成效的依據
create table if not exists send_log (
  id          bigint generated always as identity primary key,
  send_date   date not null,
  member_id   text not null,
  branch      text not null,
  trigger     text not null,
  message     text not null,
  status      text not null,              -- 已發送／發送失敗（原因）／未綁定／人工發送（SEND-03）
  confirmer   text not null default '',
  source      text not null default '系統',
  fail_reason text,
  created_at  timestamptz not null default now(),
  unique (send_date, member_id)            -- 同一筆名單只能送出一次（FLOW-06）
);

-- CON-07、CON-08 LINE 封鎖／解除封鎖（不在 8 份匯出檔裡，由系統保存）
create table if not exists line_events (
  id           bigint generated always as identity primary key,
  member_id    text not null,
  event_date   date not null,
  type         text not null check (type in ('block', 'unblock')),
  line_user_id text not null default '',
  created_at   timestamptz not null default now()
);

-- PERM-05 設定（優惠、範本、假日表），行銷可以自己改
create table if not exists settings (
  key   text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table snapshot_files enable row level security;
alter table judgment_days  enable row level security;
alter table judgments      enable row level security;
alter table send_log       enable row level security;
alter table line_events    enable row level security;
alter table settings       enable row level security;
revoke execute on function merge_fill(date, text, jsonb) from anon, authenticated;

-- 快照 bucket（私有）
insert into storage.buckets (id, name, public) values ('snapshots', 'snapshots', false)
  on conflict (id) do nothing;
