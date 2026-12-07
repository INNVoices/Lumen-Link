$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog=New-Object Windows.Forms.FolderBrowserDialog
$dialog.Description='GPT-Agent: выберите рабочую папку проекта'
$dialog.ShowNewFolderButton=$true
$owner=New-Object Windows.Forms.Form
$owner.TopMost=$true
$owner.ShowInTaskbar=$false
try {
  if($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {[Console]::Write($dialog.SelectedPath)}
} finally {$dialog.Dispose();$owner.Dispose()}
