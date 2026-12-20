#!/usr/bin/env pwsh
# 把 ci/test.yml 安装为 GitHub Actions 工作流 .github/workflows/test.yml，然后提交并推送。
# 为什么需要它：创建/更新 .github/workflows/* 的推送必须使用带 `workflow` scope 的令牌
# （classic PAT 勾选 workflow，或 fine-grained PAT 勾选 Workflows: Read and write）；
# 当前仓库维护用的令牌没有该权限，GitHub 会拒绝含工作流文件的推送，所以工作流模板先放在 ci/ 下版本管理。
# 用法（在仓库根目录）：pwsh ./ci/install-workflow.ps1 [-Push]
param([switch]$Push)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $PSScriptRoot 'test.yml'
$dstDir = Join-Path $root '.github/workflows'
New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
Copy-Item $src (Join-Path $dstDir 'test.yml') -Force
Write-Host "installed: $(Join-Path $dstDir 'test.yml')"
if ($Push) {
  git -C $root add .github/workflows/test.yml
  git -C $root commit -m 'ci: enable offline test workflow'
  git -C $root push origin main
}
