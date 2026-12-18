# Windows 开机自启部署说明

## 方式一：任务计划程序（无需第三方软件）

1. 先在项目目录运行一次 `powershell -ExecutionPolicy Bypass -File .\start.ps1`，确保 `.venv` 与依赖已自动安装并通过 SHA-256 校验。
2. 以管理员权限打开 PowerShell，执行以下命令注册开机自启任务：

```powershell
$Repo = "C:\opt\saig-06-knife-detection"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Repo\start.ps1`"" `
  -WorkingDirectory $Repo
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "SAIG-06-Knife-Detection" -Action $Action -Trigger $Trigger -Settings $Settings -User "SYSTEM" -RunLevel Highest
```

3. 验证任务状态与健康接口：`curl http://127.0.0.1:3046/api/health`。

## 方式二：NSSM 托管为 Windows 系统服务

```powershell
nssm install SAIG06Knife "C:\opt\saig-06-knife-detection\.venv\Scripts\python.exe" "-m uvicorn server.app:app --host 0.0.0.0 --port 3046"
nssm set SAIG06Knife AppDirectory "C:\opt\saig-06-knife-detection"
nssm set SAIG06Knife AppStdout "C:\opt\saig-06-knife-detection\service.log"
nssm set SAIG06Knife AppStderr "C:\opt\saig-06-knife-detection\service.log"
nssm start SAIG06Knife
```
