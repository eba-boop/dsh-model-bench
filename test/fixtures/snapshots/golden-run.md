# 模型评测报告

- 运行 ID：snapshot-run-1
- 状态：done
- 开始时间：2026-12-23T00:00:00.000Z
- 结束时间：2026-12-23T00:01:00.000Z
- 口径 perfProfile：2026-12-v3
- 口径 capabilityProfile：2026-12-cap-v6
- 口径 scoreProfile：2026-12-score-v3
- 评分权重模式：fixed（固定基础权重）
- 方法论版本：2026-12-v3/2026-12-cap-v6/2026-12-score-v3
- 插件版本 / 宿主版本：0.2.0 / 0.3.0-rc.4
- 创建者：tester
- 目标：Alpha Fast（alpha/alpha/fast）
- 选项：套件 perf/capability/stability · 重复 3 · 稳定性重复 4 · burst 4 · 档位 default · 并发 1 · 预算 800 · 长上下文 24000 字符

## 总览

| 目标 | 等级 | 综合 | 能力 | Hard 能力 | 速度 | 稳定性 | 输出吞吐 (tok/s) | TTFT S (ms) | TTFT M (ms) | TTFT L (ms) | 思考档位 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Alpha Fast<br>alpha/alpha/fast | A | 86.8 | 88.5 | — | 75.0 | 96.0 | 110.5 | 120 | 420 | 1800 | high |

## 目标明细

### 1. Alpha Fast（alpha/alpha/fast）

- 状态：done
- 等级：A
- 综合：86.8（能力 88.5 / 速度 75.0 / 稳定性 96.0）

#### 关键指标

- 输出吞吐（decode）：110.5 tok/s
- TTFT S：120 ms
- TTFT M：420 ms
- TTFT L：1800 ms
- TTFT ZH：600 ms
- ITL P50：18.2 ms
- ITL P95：45.6 ms
- 缓存复用率：42.0%
- 能力·Mid 得分率：85.7%（2 题）
- decode 吞吐 95% CI：105.2–116.1 tok/s（n=3，95% bootstrap）
- TTFT S 95% CI：118–123 ms（n=3，95% bootstrap）
- TTFT M 95% CI：—
- TTFT L 95% CI：—
- TTFT ZH 95% CI：—
- 思考占比：31.0%
- 稳定性·成功率 95% 区间：4/4 → 1.00 [0.51, 1.00]
- 稳定性·JSON 精确率 95% 区间：4/4 → 1.00 [0.51, 1.00]
- 稳定性·优雅收尾 95% 区间：3/3 → 1.00 [0.44, 1.00]
- 速度来源：同批次相对（同轮同口径目标 ≥3）

#### 失败 / 未满分探针

- **json-strict**（capability） — 分数 0.8 · age 顺序错误: 22,54,27 · 分项：json=1 structure=1 name=1 age=0 city=1
- **code-lru**（capability） — 分数 0.8 · 沙箱 5/5 · t1: got 1, want 2 · 分项：functional=0.8

#### 跳过探针

无跳过探针
