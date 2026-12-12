# Phase 1: Cleanup and agent foundation - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-12
**Phase:** 1-cleanup-and-agent-foundation
**Areas discussed:** UI spec placement, Cách xoá đồ cũ

---

## UI spec in docs/ (placement)

| Option | Description | Selected |
|--------|-------------|----------|
| Phase riêng sau Phase 1 | Insert UI phase right after Phase 1 | ✓ |
| Gộp vào Phase 1 | One huge phase | |
| Làm UI trước Phase 1 | UI first | |
| Rải dần vào các phase | Per-phase UI slices | |

| Option | Description | Selected |
|--------|-------------|----------|
| Giao diện + bố cục bắt buộc | Visual + layout mandatory; new features become requirements | ✓ |
| Chỉ giao diện | Visual only, new features to backlog | |
| Làm đúng toàn bộ đặc tả | Everything in v1 incl. stepper | |

**Result:** Phase 01.1 inserted; 17 new requirements (UI-01..10, AGLOG-01, MON-01..02 in 01.1; APP-01, DEPL-04, DEPL-05 in Phase 2; SRV-01 in Phase 8).

## Cách xoá đồ cũ

| Option | Description | Selected |
|--------|-------------|----------|
| Thùng rác 7 ngày | Move to trash, auto purge after 7 days | ✓ |
| Xoá hẳn sau xác nhận | Typed confirm then delete | |
| Kéo về máy rồi xoá | Download tar first | |

| Option | Description | Selected |
|--------|-------------|----------|
| Mục chung trong Kiểm kê | "Còn sót" list with per-item cleanup | ✓ |
| Trên trang app mailchecker | App-specific button | |
| Chạy một lần bằng lệnh | No UI | |

| Option | Description | Selected |
|--------|-------------|----------|
| Theo quy tắc | Detect leftovers by rules | ✓ |
| Chỉ 3 thứ đã biết | Hard-coded | |

| Option | Description | Selected |
|--------|-------------|----------|
| Chặn cứng | Refuse if in use, no override | ✓ |
| Cảnh báo, cho phép vượt | Typed override | |

| Option | Description | Selected |
|--------|-------------|----------|
| Nén tar.gz, có nút 'Xoá ngay' | Compressed trash, restore + delete now | ✓ |
| Chuyển nguyên, không nén | Plain mv | |

| Option | Description | Selected |
|--------|-------------|----------|
| Chỉ cập nhật PROJECT.md | No new attention rule | ✓ |
| Thêm dòng vào Cần chú ý | Remind about leftovers/trash | |

---

## Claude's Discretion

Locks (refuse, no queue), RAM/disk preflight thresholds, agent version skew handling (warn + hide types), vpsctl stays single file, config guard helper, golden test harness, server id capture in deploy chain.

## Deferred Ideas

- Attention-list reminder for leftovers/trash expiry (declined).
