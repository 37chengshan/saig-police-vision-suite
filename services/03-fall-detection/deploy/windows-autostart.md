# Windows 开机自启配置（安护守望 · #03）

1. 先在仓库目录执行一次 `powershell -ExecutionPolicy Bypass -File .\start.ps1` 完成虚拟环境与依赖安装。
2. 以管理员打开 PowerShell，注册 Windows 计划任务（开机自动在后台启动 `http://127.0.0.1:4303`）：

```powershell
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\saig\saig-fall03\start.ps1"
$trigger = New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName "saig-fall03" -Action $action -Trigger $trigger -RunLevel Highest -Force
```
