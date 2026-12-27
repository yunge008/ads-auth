-- 人员表加「离职日」（1227.813，负责人 12-27）：当月只要有一天在职，页面按在职显示；离职次月起置灰、收进折叠栏。
-- 只影响显示，不参与归因判定。可重复执行；回退：alter table public.staff_sheets drop column left_date;
alter table public.staff_sheets add column if not exists left_date date;
comment on column public.staff_sheets.left_date is '离职日（最后工作日）；在职为空';

-- 现有 5 行停用记录的初始值，依据写在行尾；只看年月，日不准不影响显示。不对就在「设置 → 人员表」改
update public.staff_sheets s
   set left_date = v.d
  from (values
    ('阿木',   'BD',     date '2026-06-30'),  -- 绩效配置表 PH 负责截止日；最后发样同日
    ('何莎莎', 'BD',     date '2026-10-15'),  -- 绩效配置表 PH 负责截止日；最后登记同日
    ('邹婷',   'EDITOR', date '2026-07-10'),  -- 剪辑表最后一条视频
    ('王诗蔓', 'EDITOR', date '2026-12-25'),  -- 人员表停用那天；剪辑表最后一条视频 12-12
    ('阿南',   'EDITOR', date '2026-02-03')   -- 剪辑表最后一条视频，之后转 BD
  ) as v(name, role, d)
 where s.name = v.name and s.role = v.role and not s.active and s.left_date is null;

select name, role, active, left_date from public.staff_sheets order by active desc, sort_order;
