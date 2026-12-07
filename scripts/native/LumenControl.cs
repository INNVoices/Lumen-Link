// Lumen Link — микропрограмма управления распакованной сборкой.
// Ничего не устанавливает и не копирует: работает из своей папки (рядом app\ и extension\) и только включает/выключает
// подключение к Chrome/Edge, постоянный терминал, IDA и Agent Bridge в настройках текущего пользователя.
// --sandbox <dir> переносит реестр, настройки, секреты и SSH-ключ в файлы внутри <dir> (для проверок без следов в системе).
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Web.Script.Serialization;
using Microsoft.Win32;

public sealed class LumenEnv {
 public const string HostName = "com.innvoices.gpt_agent";
 public const string IdaName = "ida_bridge_v2", BridgeName = "agent_bridge", TokenName = "l2ue5-ida-token";
 public static readonly string[] Browsers = { "Google\\Chrome", "Microsoft\\Edge" };
 static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
 public readonly string Root, Sandbox;
 public LumenEnv(string root, string sandbox) { Root = Path.GetFullPath(root); Sandbox = sandbox == null ? null : Path.GetFullPath(sandbox); if (Sandbox != null) Directory.CreateDirectory(Sandbox); }

 public string App { get { return Path.Combine(Root, "app"); } }
 public string Extension { get { return Path.Combine(Root, "extension"); } }
 public string HostExe { get { return Path.Combine(App, "GPT-Agent.NativeHost.exe"); } }
 public string Manifest { get { return Path.Combine(Root, "native-host.json"); } }
 string Backup { get { return Path.Combine(Root, "previous-registration.json"); } }
 public string DataDir { get { return Sandbox != null ? Path.Combine(Sandbox, "data") : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "INNVoices", "GPT-Agent", "native"); } }
 public string SshDir { get { return Sandbox != null ? Path.Combine(Sandbox, "ssh") : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh"); } }
 public string KeyPath { get { return Path.Combine(SshDir, "agent_bridge_lumen"); } }
 public string KnownHosts { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh", "known_hosts"); } }
 static string SystemTool(string name) { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "OpenSSH", name); }

 // ---- реестр (в песочнице — файл registry.json)
 string RegFile { get { return Path.Combine(Sandbox, "registry.json"); } }
 Dictionary<string, object> RegSandbox() { return File.Exists(RegFile) ? Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(RegFile)) : new Dictionary<string, object>(); }
 public string RegGet(string browser) {
  if (Sandbox != null) { object v; return RegSandbox().TryGetValue(browser, out v) ? (string)v : null; }
  using (var key = Registry.CurrentUser.OpenSubKey("Software\\" + browser + "\\NativeMessagingHosts\\" + HostName)) return key == null ? null : key.GetValue("") as string;
 }
 void RegSet(string browser, string value) {
  if (Sandbox != null) { var all = RegSandbox(); if (value == null) all.Remove(browser); else all[browser] = value; WriteJson(RegFile, all); return; }
  string path = "Software\\" + browser + "\\NativeMessagingHosts\\" + HostName;
  if (value == null) Registry.CurrentUser.DeleteSubKeyTree(path, false);
  else using (var key = Registry.CurrentUser.CreateSubKey(path)) key.SetValue("", value);
 }

 // ---- подключение к браузеру
 public bool ChromeOn { get { return Browsers.Any(b => Same(RegGet(b), Manifest)); } }
 public void SetChrome(bool on) {
  if (on) {
   if (!File.Exists(HostExe)) throw new IOException("Рядом с программой нет app\\GPT-Agent.NativeHost.exe. Запускайте Lumen Link.exe из распакованной папки целиком.");
   var identity = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(App, "host-identity.json")));
   WriteJson(Manifest, new Dictionary<string, object> { { "name", HostName }, { "description", "Lumen Link local tools" }, { "path", HostExe }, { "type", "stdio" }, { "allowed_origins", new[] { (string)identity["origin"] } } });
   var previous = File.Exists(Backup) ? Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Backup)) : new Dictionary<string, object>();
   foreach (string b in Browsers) { string old = RegGet(b); if (old != null && !Same(old, Manifest) && !previous.ContainsKey(b)) previous[b] = old; RegSet(b, Manifest); }
   if (previous.Count > 0) WriteJson(Backup, previous);
  } else {
   var previous = File.Exists(Backup) ? Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Backup)) : new Dictionary<string, object>();
   foreach (string b in Browsers) { if (!Same(RegGet(b), Manifest)) continue; object old; RegSet(b, previous.TryGetValue(b, out old) && old is string && File.Exists((string)old) ? (string)old : null); }
  }
 }
 public string PreviousOwner { get { foreach (string b in Browsers) { string v = RegGet(b); if (v != null && !Same(v, Manifest)) return v; } return null; } }
 // Запущенные локальные компоненты: папка app каждого. В песочнице — список из hosts.json (настоящие процессы не трогаются).
 string HostsFile { get { return Path.Combine(Sandbox, "hosts.json"); } }
 public List<string> RunningHosts() {
  if (Sandbox != null) return File.Exists(HostsFile) ? Json.Deserialize<List<string>>(File.ReadAllText(HostsFile)) : new List<string>();
  var dirs = new List<string>();
  foreach (var p in Process.GetProcessesByName("GPT-Agent.NativeHost")) { try { dirs.Add(Path.GetDirectoryName(p.MainModule.FileName)); } catch { } finally { p.Dispose(); } }
  return dirs.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
 }
 public List<string> HostsToStop(bool connectingThisFolder) { return RunningHosts().Where(d => Same(d, App) != connectingThisFolder).ToList(); }
 // Тот же сигнал, которым установщик останавливает свои экземпляры: компонент закрывается, расширение переподключается само
 // и Chrome запускает компонент по текущей регистрации.
 public void StopHosts(IEnumerable<string> dirs) {
  foreach (string dir in dirs.ToList()) {
   if (Sandbox != null) { var left = RunningHosts().Where(d => !Same(d, dir)).ToList(); File.WriteAllText(HostsFile, Json.Serialize(left)); continue; }
   string name = "Local\\GPTAgent.Stop." + InstallId(dir);
   try { using (var signal = System.Threading.EventWaitHandle.OpenExisting(name)) signal.Set(); } catch (System.Threading.WaitHandleCannotBeOpenedException) { }
  }
  if (Sandbox == null) { var until = DateTime.UtcNow.AddSeconds(5); while (DateTime.UtcNow < until && RunningHosts().Any(d => dirs.Any(x => Same(x, d)))) System.Threading.Thread.Sleep(200); }
 }
 static string InstallId(string root) { using (var sha = System.Security.Cryptography.SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(root).TrimEnd('\\').ToLowerInvariant()))).Replace("-", "").Substring(0, 24); }

 // ---- настройки исполнителя
 string DataFile(string name) { return Path.Combine(DataDir, name); }
 Dictionary<string, object> ReadData(string name) { string f = DataFile(name); if (!File.Exists(f)) return new Dictionary<string, object>(); string text = File.ReadAllText(f).TrimStart('﻿'); return text.Trim().Length == 0 ? new Dictionary<string, object>() : Json.Deserialize<Dictionary<string, object>>(text); }
 void WriteData(string name, object value) { Directory.CreateDirectory(DataDir); WriteJson(DataFile(name), value); }
 static Dictionary<string, object> Section(Dictionary<string, object> parent, string key) { object v; if (parent.TryGetValue(key, out v) && v is Dictionary<string, object>) return (Dictionary<string, object>)v; var created = new Dictionary<string, object>(); parent[key] = created; return created; }

 public bool TerminalOn { get { object v; var t = Section(ReadData("policy.json"), "terminal"); return t.TryGetValue("enabled", out v) && v is bool && (bool)v; } }
 public void SetTerminal(bool on) { var policy = ReadData("policy.json"); Section(policy, "terminal")["enabled"] = on; if (!policy.ContainsKey("ssh")) policy["ssh"] = new Dictionary<string, object> { { "enabled", false }, { "profiles", new Dictionary<string, object>() } }; WriteData("policy.json", policy); }

 List<object> Upstreams(Dictionary<string, object> doc) { object v; if (doc.TryGetValue("upstreams", out v) && v is System.Collections.ArrayList) return ((System.Collections.ArrayList)v).Cast<object>().ToList(); return new List<object>(); }
 static string NameOf(object entry) { var d = entry as Dictionary<string, object>; object n; return d != null && d.TryGetValue("name", out n) ? n as string : null; }
 public bool UpstreamOn(string name) { return Upstreams(ReadData("upstreams.json")).Any(u => NameOf(u) == name); }
 public void SetUpstream(string name, bool on) {
  var doc = ReadData("upstreams.json"); var list = Upstreams(doc).Where(u => NameOf(u) != name).ToList();
  if (on) {
   var template = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(Root, "config", "upstreams.json")).TrimStart('﻿'));
   var entry = Upstreams(template).Cast<Dictionary<string, object>>().FirstOrDefault(u => NameOf(u) == name);
   if (entry == null) throw new IOException("В config\\upstreams.json нет описания " + name);
   if (name == BridgeName) {
    entry["command"] = SystemTool("ssh.exe");
    entry["args"] = new object[] { "-T", "-i", KeyPath, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + KnownHosts, "-o", "ServerAliveInterval=30", BridgeTarget(entry) };
   }
   list.Add(entry);
   object writes; if (!doc.TryGetValue("allowUpstreamWrites", out writes)) doc["allowUpstreamWrites"] = name == BridgeName;
   if (name == BridgeName) doc["allowUpstreamWrites"] = true;
  }
  doc["upstreams"] = list; WriteData("upstreams.json", doc);
 }
 static string BridgeTarget(Dictionary<string, object> entry) { object a; if (entry.TryGetValue("args", out a) && a is System.Collections.ArrayList) { var args = (System.Collections.ArrayList)a; if (args.Count > 0) return (string)args[args.Count - 1]; } return "agentbridge@193.107.203.127"; }
 public string BridgeHost { get { var template = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(Root, "config", "upstreams.json")).TrimStart('﻿')); var entry = Upstreams(template).Cast<Dictionary<string, object>>().First(u => NameOf(u) == BridgeName); string target = BridgeTarget(entry); return target.Substring(target.IndexOf('@') + 1); } }

 // ---- секрет IDA: тем же хранилищем, что читает исполнитель (Диспетчер учётных данных через dist\secrets\keyring.js)
 public bool HasToken() {
  return Node("const{SecretStore}=await import(process.argv[1]);process.stdout.write(new SecretStore().get('" + TokenName + "')?'yes':'no')", null).Trim() == "yes";
 }
 public void SetToken(string value) {
  if (string.IsNullOrWhiteSpace(value)) throw new IOException("Пустой токен не сохранён.");
  Node("let s='';for await(const c of process.stdin)s+=c;const{SecretStore}=await import(process.argv[1]);new SecretStore().set('" + TokenName + "',s.replace(/\\r?\\n$/,''));process.stdout.write('ok')", value);
 }
 string Node(string script, string input) {
  var info = new ProcessStartInfo(Path.Combine(App, "runtime", "node.exe")) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, WorkingDirectory = App };
  // В песочнице — подставной модуль с тем же интерфейсом SecretStore, пишущий в файл внутри песочницы.
  string module = new Uri(Sandbox != null ? Path.Combine(Sandbox, "keyring.mjs") : Path.Combine(App, "dist", "secrets", "keyring.js")).AbsoluteUri;
  info.Arguments = "--input-type=module -e \"" + script.Replace("\"", "\\\"") + "\" \"" + module + "\"";
  using (var p = Process.Start(info)) {
   if (input != null) { var w = new StreamWriter(p.StandardInput.BaseStream, new UTF8Encoding(false)); w.Write(input); w.Flush(); }
   p.StandardInput.Close();
   var errTask = p.StandardError.ReadToEndAsync(); string output = p.StandardOutput.ReadToEnd();
   if (!p.WaitForExit(20000)) { try { p.Kill(); } catch { } throw new IOException("Хранилище учётных данных не ответило."); }
   if (p.ExitCode != 0) throw new IOException("Хранилище учётных данных: " + errTask.Result.Trim().Split('\n').Last());
   return output;
  }
 }

 // ---- SSH-ключ моста
 public bool HasKey { get { return File.Exists(KeyPath) && File.Exists(KeyPath + ".pub"); } }
 public void CreateKey() {
  if (HasKey) return; Directory.CreateDirectory(SshDir);
  var info = new ProcessStartInfo(SystemTool("ssh-keygen.exe"), "-q -t ed25519 -C lumen-link -N \"\" -f \"" + KeyPath + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true };
  using (var p = Process.Start(info)) { string err = p.StandardError.ReadToEnd(); p.WaitForExit(); if (p.ExitCode != 0 || !HasKey) throw new IOException("ssh-keygen: " + err.Trim()); }
 }
 public bool HostKnown {
  get {
   if (!File.Exists(KnownHosts)) return false;
   var info = new ProcessStartInfo(SystemTool("ssh-keygen.exe"), "-F " + BridgeHost + " -f \"" + KnownHosts + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
   try { using (var p = Process.Start(info)) { p.StandardOutput.ReadToEnd(); p.WaitForExit(); return p.ExitCode == 0; } } catch { return false; }
  }
 }

 static bool Same(string a, string b) { return a != null && b != null && string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase); }
 static void WriteJson(string file, object value) { string temporary = file + ".tmp"; File.WriteAllText(temporary, Json.Serialize(value), new UTF8Encoding(false)); if (File.Exists(file)) File.Replace(temporary, file, null); else File.Move(temporary, file); }
}

public static class LumenControl {
 public const string Version = "1.13.0";

 static void Render(FrameworkElement content, int w, int h, string file) {
  content.Measure(new Size(w, h)); content.Arrange(new Rect(0, 0, w, h)); content.UpdateLayout();
  var bitmap = new System.Windows.Media.Imaging.RenderTargetBitmap(w, h, 96, 96, PixelFormats.Pbgra32); bitmap.Render(content);
  var encoder = new System.Windows.Media.Imaging.PngBitmapEncoder(); encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap)); using (var f = File.Create(file)) encoder.Save(f);
 }
 static int SelfTest(LumenEnv env, string report, string pngPrefix) {
  var application = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown }; var results = new List<object>(); int failures = 0;
  application.Startup += async (sender, e) => {
   ControlWindow window = null;
   try {
    window = new ControlWindow(env);
    var click = typeof(System.Windows.Controls.Primitives.ButtonBase).GetMethod("OnClick", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance);
    Func<string, Func<Task>, Func<bool>, Task> step = async (name, act, expect) => {
     await act(); var started = DateTime.UtcNow;
     while (window.Busy && (DateTime.UtcNow - started).TotalSeconds < 30) await Task.Delay(50);
     await Task.Delay(400); // фоновая проверка токена обновляет подпись
     bool ok = !window.Busy && !window.StatusIsError && expect(); if (!ok) failures++;
     Render((FrameworkElement)window.Content, (int)window.Width, (int)window.Height, pngPrefix + results.Count + ".png");
     results.Add(new { step = name, ok = ok, status = window.StatusText, error = window.StatusIsError, chrome = window.chrome.IsChecked, terminal = window.terminal.IsChecked, ida = window.ida.IsChecked, bridge = window.bridge.IsChecked });
    };
    Func<ToggleButton, Func<Task>> press = t => () => { click.Invoke(t, null); return Task.FromResult(0); };
    await step("start", () => Task.FromResult(0), () => true);
    // Работает прежний компонент: переключение с подтверждением останавливает его (в песочнице — запись в hosts.json).
    File.WriteAllText(Path.Combine(env.Sandbox, "hosts.json"), new JavaScriptSerializer().Serialize(new[] { Path.Combine(env.Sandbox, "old-app") }));
    window.AutoConfirm = true;
    await step("chrome on (old host stopped)", press(window.chrome), () => env.ChromeOn && env.RunningHosts().Count == 0);
    await step("terminal on", press(window.terminal), () => env.TerminalOn);
    await step("ida on", press(window.ida), () => env.UpstreamOn(LumenEnv.IdaName));
    await step("token", () => { window.SaveToken("tok \"q\" ё"); return Task.FromResult(0); }, () => env.HasToken());
    await step("bridge on", press(window.bridge), () => env.UpstreamOn(LumenEnv.BridgeName));
    await step("key", () => { window.CreateKey(); return Task.FromResult(0); }, () => env.HasKey);
    await step("terminal off", press(window.terminal), () => !env.TerminalOn);
    await step("ida off", press(window.ida), () => !env.UpstreamOn(LumenEnv.IdaName));
    File.WriteAllText(Path.Combine(env.Sandbox, "hosts.json"), new JavaScriptSerializer().Serialize(new[] { env.App }));
    window.AutoConfirm = false;
    await step("chrome off, later (own host kept)", press(window.chrome), () => !env.ChromeOn && env.RunningHosts().Count == 1);
   } catch (Exception x) { failures++; results.Add(new { step = "exception", ok = false, status = x.ToString() }); }
   File.WriteAllText(report, new JavaScriptSerializer().Serialize(new { failures = failures, steps = results }), new UTF8Encoding(false));
   application.Shutdown(failures == 0 ? 0 : 1);
  };
  return application.Run();
 }
 static object TokenState(LumenEnv env) { try { return env.HasToken(); } catch { return null; } }
 [STAThread] public static int Main(string[] args) {
  string root = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
  int i = Array.IndexOf(args, "--root"); if (i >= 0 && i + 1 < args.Length) root = args[i + 1];
  i = Array.IndexOf(args, "--sandbox"); string sandbox = i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
  var env = new LumenEnv(root, sandbox);
  // Командный режим для проверок: --set chrome=on terminal=off ida=on bridge=on token=VALUE key=create --status <file>
  i = Array.IndexOf(args, "--set");
  if (i >= 0 || args.Contains("--status")) {
   try {
    if (i >= 0) foreach (string pair in args.Skip(i + 1).TakeWhile(a => !a.StartsWith("--"))) {
     string k = pair.Split('=')[0], v = pair.Substring(k.Length + 1); bool on = v == "on";
     if (k == "chrome") env.SetChrome(on); else if (k == "terminal") env.SetTerminal(on); else if (k == "ida") env.SetUpstream(LumenEnv.IdaName, on); else if (k == "bridge") env.SetUpstream(LumenEnv.BridgeName, on); else if (k == "token") env.SetToken(v); else if (k == "key") env.CreateKey(); else throw new ArgumentException(pair);
    }
    int s = Array.IndexOf(args, "--status");
    if (s >= 0 && s + 1 < args.Length) File.WriteAllText(args[s + 1], new JavaScriptSerializer().Serialize(new { chrome = env.ChromeOn, terminal = env.TerminalOn, ida = env.UpstreamOn(LumenEnv.IdaName), bridge = env.UpstreamOn(LumenEnv.BridgeName), token = TokenState(env), key = env.HasKey, previous = env.PreviousOwner }), new UTF8Encoding(false));
    return 0;
   } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
  }
  // Самопроверка окна (только в песочнице): настоящие обработчики щелчков в цикле сообщений WPF, окно не показывается.
  i = Array.IndexOf(args, "--self-test");
  if (i >= 0 && i + 2 < args.Length) { if (sandbox == null) return 2; return SelfTest(env, args[i + 1], args[i + 2]); }
  var application = new Application(); var window = new ControlWindow(env, args.Contains("--render-preview"));
  i = Array.IndexOf(args, "--render-preview");
  if (i >= 0 && i + 1 < args.Length) {
   var content = (FrameworkElement)window.Content; window.Content = null; int w = (int)window.Width, h = (int)window.Height;
   var surface = new Border { Width = w, Height = h, Background = window.Background, Child = content }; surface.Measure(new Size(w, h)); surface.Arrange(new Rect(0, 0, w, h)); surface.UpdateLayout();
   var bitmap = new System.Windows.Media.Imaging.RenderTargetBitmap(w, h, 96, 96, PixelFormats.Pbgra32); bitmap.Render(surface);
   var encoder = new System.Windows.Media.Imaging.PngBitmapEncoder(); encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap)); using (var file = File.Create(args[i + 1])) encoder.Save(file); return 0;
  }
  application.Run(window); return 0;
 }
}

public sealed class ControlWindow : Window {
 readonly LumenEnv env; bool busy, loading;
 TextBlock status; ProgressBar progress; Button close;
 public ToggleButton chrome, terminal, ida, bridge; Button tokenButton, keyButton; TextBlock chromeNote, idaNote, bridgeNote, terminalNote;
 public ControlWindow(LumenEnv env, bool syncToken = false) {
  this.env = env;
  Title = "Lumen Link"; Width = 440; Height = 640; ResizeMode = ResizeMode.NoResize; WindowStartupLocation = WindowStartupLocation.CenterScreen; WindowStyle = WindowStyle.None; Background = Brush("#191919"); Foreground = Brush("#EEEDE9"); FontFamily = new FontFamily("Segoe UI Variable, Segoe UI");
  var frame = new Border { BorderBrush = Brush("#454545"), BorderThickness = new Thickness(1), Background = new LinearGradientBrush(Color.FromRgb(43, 43, 43), Color.FromRgb(22, 22, 22), 75) }; Content = frame;
  var layout = new Grid(); frame.Child = layout;
  // Шапка: за неё (и за любое место окна, кроме кнопок и переключателей) окно перетаскивается.
  var header = new Border { Height = 40, VerticalAlignment = VerticalAlignment.Top, Background = Brush("#202020"), BorderBrush = Brush("#333333"), BorderThickness = new Thickness(0, 0, 0, 1), Cursor = System.Windows.Input.Cursors.SizeAll };
  var caption = new TextBlock { Text = "Lumen Link", FontSize = 12, Foreground = Brush("#ACABA6"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(16, 0, 0, 0) };
  header.Child = caption; layout.Children.Add(header);
  MouseLeftButtonDown += (s, e) => { if (e.ButtonState == System.Windows.Input.MouseButtonState.Pressed) { try { DragMove(); } catch (InvalidOperationException) { } } };
  close = MakeButton("×", false); close.Width = 32; close.Height = 28; close.HorizontalAlignment = HorizontalAlignment.Right; close.VerticalAlignment = VerticalAlignment.Top; close.Margin = new Thickness(0, 6, 8, 0); close.ToolTip = "Закрыть"; System.Windows.Automation.AutomationProperties.SetName(close, "Закрыть"); close.Click += (s, e) => Close(); layout.Children.Add(close);
  var body = new StackPanel { Margin = new Thickness(40, 58, 40, 28), VerticalAlignment = VerticalAlignment.Top }; layout.Children.Add(body);
  var logo = new Grid { Width = 56, Height = 56, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 16) };
  logo.Children.Add(new Border { CornerRadius = new CornerRadius(17), BorderThickness = new Thickness(1), BorderBrush = Brush("#777671"), Background = new LinearGradientBrush(Color.FromRgb(77, 77, 75), Color.FromRgb(40, 40, 39), 90) });
  logo.Children.Add(new TextBlock { Text = "◒", FontSize = 34, Foreground = Brush("#E8E7E2"), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, -4, 0, 0) }); body.Children.Add(logo);
  var title = Label("Lumen Link", 26, "#F1F0EC"); title.FontWeight = FontWeights.SemiBold; body.Children.Add(title);
  var subtitle = Label(env.Sandbox != null ? "Песочница · " + LumenControl.Version : "Ваш проект в ChatGPT · " + LumenControl.Version, 13, "#ACABA6"); subtitle.Margin = new Thickness(0, 5, 0, 18); body.Children.Add(subtitle);

  chrome = Row(body, "Подключение к Chrome", "Расширение запускает локальный компонент из этой папки", out chromeNote, null);
  terminal = Row(body, "Постоянный терминал", "Сборки .ps1/.cmd, получение кука, долгие команды", out terminalNote, null);
  tokenButton = MakeButton("Токен…", false); ida = Row(body, "IDA", "Удалённая IDA KR582, только чтение", out idaNote, tokenButton);
  keyButton = MakeButton("Ключ…", false); bridge = Row(body, "Agent Bridge", "Очередь задач по своему SSH-ключу", out bridgeNote, keyButton);

  // Статус — в общей колонке под переключателями, чтобы длинный текст не наезжал на строки.
  status = Label("", 12, "#BCBBB6"); status.Margin = new Thickness(0, 2, 0, 0); status.MinHeight = 34; status.MaxHeight = 52; status.TextTrimming = TextTrimming.CharacterEllipsis; body.Children.Add(status);
  var bottom = new StackPanel { VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(40, 0, 40, 26) }; layout.Children.Add(bottom);
  progress = new ProgressBar { Height = 2, IsIndeterminate = true, Visibility = Visibility.Hidden, Foreground = Brush("#E7E6E0"), Background = Brush("#393939"), BorderThickness = new Thickness(0), Margin = new Thickness(0, 0, 0, 12) }; bottom.Children.Add(progress);
  var open = MakeButton("Открыть папку расширения", true); open.Height = 44; bottom.Children.Add(open);
  open.Click += (s, e) => { try { Process.Start(new ProcessStartInfo(env.Extension) { UseShellExecute = true }); Say("Chrome → chrome://extensions → Режим разработчика → Загрузить распакованное → эта папка.", false); } catch (Exception x) { Say(x.Message, true); } };

  // Состояние переключателя читается здесь, в потоке окна; в фоновую задачу уходит только готовое значение.
  chrome.Click += (s, e) => {
   bool on = chrome.IsChecked == true; var running = env.HostsToStop(on);
   // Прежний компонент держит соединение расширения; после его остановки расширение само подключается по новой регистрации.
   bool now = running.Count == 0 || Confirm(on ? "Работает Lumen Link из другой папки" : "Работает Lumen Link из этой папки",
    "Переключить сразу? Команды, которые он сейчас выполняет в чатах, прервутся; расширение само подключится к " + (on ? "этой папке" : "прежней установке") + " за несколько секунд.", "Переключить сейчас", "Позже");
   Apply(() => {
    env.SetChrome(on); if (now) env.StopHosts(running);
    string target = on ? "этой папке" : (env.PreviousOwner != null ? "прежней установке" : null);
    if (target == null) return "Выключено.";
    return running.Count == 0 || now ? "Готово. Расширение само подключится к " + target + " — перезапускать Chrome не нужно." : "Сохранено. Расширение перейдёт к " + target + ", когда работающий сейчас компонент закроется (например, после перезагрузки расширения).";
   });
  };
  terminal.Click += (s, e) => { bool on = terminal.IsChecked == true; Apply(() => { env.SetTerminal(on); return "Применено: открытые чаты получат изменения сами."; }); };
  ida.Click += (s, e) => { bool on = ida.IsChecked == true; Apply(() => { env.SetUpstream(LumenEnv.IdaName, on); return on && !SafeHasToken() ? "IDA включена. Добавьте токен кнопкой «Токен…»." : "Применено: открытые чаты получат изменения сами."; }); };
  bridge.Click += (s, e) => { bool on = bridge.IsChecked == true; Apply(() => { env.SetUpstream(LumenEnv.BridgeName, on); return !on ? "Применено." : !env.HasKey ? "Мост включён. Создайте ключ кнопкой «Ключ…» и отправьте .pub владельцу моста." : !env.HostKnown ? "Мост включён, но адреса моста нет в known_hosts: SSH откажет (ONBOARDING §5)." : "Применено: открытые чаты получат изменения сами."; }); };
  tokenButton.Click += (s, e) => { string value = AskSecret(); if (value != null) SaveToken(value); };
  keyButton.Click += (s, e) => CreateKey();

  Closing += (s, e) => { if (busy) e.Cancel = true; }; KeyDown += (s, e) => { if (e.Key == System.Windows.Input.Key.Escape && !busy) Close(); };
  SourceInitialized += (s, e) => { try { var handle = new System.Windows.Interop.WindowInteropHelper(this).Handle; int dark = 1; DwmSetWindowAttribute(handle, 20, ref dark, 4); int corner = 2; DwmSetWindowAttribute(handle, 33, ref corner, 4); } catch { } };
  Refresh(syncToken);
 }

 public void SaveToken(string value) { Apply(() => { env.SetToken(value); return "Токен сохранён в Диспетчере учётных данных Windows."; }); }
 public void CreateKey() {
  Apply(() => { env.CreateKey(); return "Открытый ключ скопирован: " + env.KeyPath + ".pub. Отправьте его владельцу моста; закрытый ключ никому не передавайте."; },
   () => { try { Clipboard.SetText(File.ReadAllText(env.KeyPath + ".pub").Trim()); } catch { } });
 }
 bool SafeHasToken() { try { return env.HasToken(); } catch { return false; } }

 void Refresh(bool sync = false) {
  loading = true;
  chrome.IsChecked = env.ChromeOn; terminal.IsChecked = env.TerminalOn; ida.IsChecked = env.UpstreamOn(LumenEnv.IdaName); bridge.IsChecked = env.UpstreamOn(LumenEnv.BridgeName);
  chromeNote.Text = chrome.IsChecked == true ? "Подключено к этой папке" : env.PreviousOwner != null ? "Сейчас подключена прежняя установка" : "Не подключено";
  bridgeNote.Text = env.HasKey ? "Ключ: " + env.KeyPath : "Ключ ещё не создан";
  keyButton.Visibility = env.HasKey ? Visibility.Collapsed : Visibility.Visible;
  loading = false;
  if (sync) { idaNote.Text = SafeHasToken() ? "Токен сохранён" : "Токен не задан"; return; }
  idaNote.Text = "Токен: проверяю…";
  Task.Run(() => { bool has = SafeHasToken(); Dispatcher.BeginInvoke(new Action(() => idaNote.Text = has ? "Токен сохранён" : "Токен не задан")); });
 }
 public bool Busy { get { return busy; } }
 public string StatusText { get { return status.Text; } }
 public bool StatusIsError { get { return lastError; } }
 bool lastError;
 // work выполняется в фоне и не трогает элементы окна; afterUi — в потоке окна после успеха.
 async void Apply(Func<string> work, Action afterUi = null) {
  if (loading || busy) return; busy = true; progress.Visibility = Visibility.Visible; SetEnabled(false); Say("", false);
  try { string message = await Task.Run(work); if (afterUi != null) afterUi(); Refresh(); Say(message, false); }
  catch (Exception x) { Refresh(); Say(x.Message, true); }
  finally { busy = false; progress.Visibility = Visibility.Hidden; SetEnabled(true); }
 }
 void SetEnabled(bool on) { foreach (UIElement e in new UIElement[] { chrome, terminal, ida, bridge, tokenButton, keyButton, close }) e.IsEnabled = on; }
 void Say(string text, bool error) { lastError = error; status.Text = text; status.Foreground = Brush(error ? "#EDADAD" : "#BCBBB6"); }

 public bool? AutoConfirm;
 bool Confirm(string head, string text, string yes, string no) {
  if (AutoConfirm.HasValue) return AutoConfirm.Value;
  var dialog = new Window { Owner = this, Width = 380, SizeToContent = SizeToContent.Height, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.CenterOwner, Background = Brush("#202020"), Foreground = Foreground, FontFamily = FontFamily };
  dialog.MouseLeftButtonDown += (s, e) => { try { dialog.DragMove(); } catch (InvalidOperationException) { } };
  var panel = new StackPanel { Margin = new Thickness(24, 22, 24, 20) };
  dialog.Content = new Border { BorderBrush = Brush("#454545"), BorderThickness = new Thickness(1), Child = panel };
  var title = Label(head, 16, "#F1F0EC"); title.FontWeight = FontWeights.SemiBold; panel.Children.Add(title);
  var hint = Label(text, 12, "#ACABA6"); hint.Margin = new Thickness(0, 6, 0, 16); panel.Children.Add(hint);
  var buttons = new Grid(); buttons.ColumnDefinitions.Add(new ColumnDefinition()); buttons.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) }); buttons.ColumnDefinitions.Add(new ColumnDefinition());
  var later = MakeButton(no, false); later.Height = 36; later.IsCancel = true; var ok = MakeButton(yes, true); ok.Height = 36; ok.IsDefault = true; Grid.SetColumn(ok, 2);
  buttons.Children.Add(later); buttons.Children.Add(ok); panel.Children.Add(buttons);
  ok.Click += (s, e) => dialog.DialogResult = true;
  return dialog.ShowDialog() == true;
 }
 string AskSecret() {
  var dialog = new Window { Owner = this, Width = 360, Height = 210, WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, WindowStartupLocation = WindowStartupLocation.CenterOwner, Background = Brush("#202020"), Foreground = Foreground, FontFamily = FontFamily };
  dialog.MouseLeftButtonDown += (s, e) => { try { dialog.DragMove(); } catch (InvalidOperationException) { } };
  var panel = new StackPanel { Margin = new Thickness(24, 22, 24, 20) };
  dialog.Content = new Border { BorderBrush = Brush("#454545"), BorderThickness = new Thickness(1), Child = panel };
  var head = Label("Токен IDA", 16, "#F1F0EC"); head.FontWeight = FontWeights.SemiBold; panel.Children.Add(head);
  var hint = Label("Хранится в Диспетчере учётных данных Windows, в файлы не пишется.", 12, "#ACABA6"); hint.Margin = new Thickness(0, 4, 0, 14); panel.Children.Add(hint);
  var box = new PasswordBox { Height = 32, FontSize = 14, Padding = new Thickness(8, 5, 8, 5), Background = Brush("#2A2A2A"), Foreground = Brush("#EEEDE9"), BorderBrush = Brush("#555555"), CaretBrush = Brush("#EEEDE9") }; panel.Children.Add(box);
  var buttons = new Grid { Margin = new Thickness(0, 16, 0, 0) }; buttons.ColumnDefinitions.Add(new ColumnDefinition()); buttons.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) }); buttons.ColumnDefinitions.Add(new ColumnDefinition());
  var cancel = MakeButton("Отмена", false); cancel.Height = 36; cancel.IsCancel = true; var save = MakeButton("Сохранить", true); save.Height = 36; save.IsDefault = true; Grid.SetColumn(save, 2);
  buttons.Children.Add(cancel); buttons.Children.Add(save); panel.Children.Add(buttons);
  string result = null; save.Click += (s, e) => { result = box.Password; dialog.DialogResult = true; };
  dialog.Loaded += (s, e) => box.Focus();
  return dialog.ShowDialog() == true && !string.IsNullOrWhiteSpace(result) ? result : null;
 }

 ToggleButton Row(Panel parent, string name, string hint, out TextBlock note, Button extra) {
  var grid = new Grid { Margin = new Thickness(0, 0, 0, 14) };
  grid.ColumnDefinitions.Add(new ColumnDefinition()); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
  var text = new StackPanel();
  text.Children.Add(new TextBlock { Text = name, FontSize = 14, FontWeight = FontWeights.Medium, Foreground = Brush("#F1F0EC") });
  text.Children.Add(new TextBlock { Text = hint, FontSize = 12, Foreground = Brush("#ACABA6"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0) });
  note = new TextBlock { FontSize = 11, Foreground = Brush("#8E8D88"), TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0) }; text.Children.Add(note);
  grid.Children.Add(text);
  if (extra != null) { extra.Height = 28; extra.MinWidth = 78; extra.Padding = new Thickness(10, 0, 10, 0); extra.FontSize = 12; extra.Margin = new Thickness(10, 0, 10, 0); extra.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(extra, 1); grid.Children.Add(extra); }
  var toggle = new ToggleButton { Width = 42, Height = 24, VerticalAlignment = VerticalAlignment.Center, Cursor = System.Windows.Input.Cursors.Hand, ToolTip = name };
  System.Windows.Automation.AutomationProperties.SetName(toggle, name);
  toggle.Template = (ControlTemplate)System.Windows.Markup.XamlReader.Parse("<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='ToggleButton'><Border x:Name='track' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' CornerRadius='12' Background='#393939' BorderBrush='#555555' BorderThickness='1'><Border x:Name='knob' Width='18' Height='18' CornerRadius='9' Margin='2,0,0,0' HorizontalAlignment='Left' Background='#9C9B96'/></Border><ControlTemplate.Triggers><Trigger Property='IsChecked' Value='True'><Setter TargetName='track' Property='Background' Value='#E7E6E0'/><Setter TargetName='track' Property='BorderBrush' Value='#F9F8F4'/><Setter TargetName='knob' Property='HorizontalAlignment' Value='Right'/><Setter TargetName='knob' Property='Margin' Value='0,0,2,0'/><Setter TargetName='knob' Property='Background' Value='#202020'/></Trigger><Trigger Property='IsMouseOver' Value='True'><Setter Property='Opacity' Value='0.88'/></Trigger><Trigger Property='IsEnabled' Value='False'><Setter Property='Opacity' Value='0.45'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='track' Property='BorderBrush' Value='#999999'/></Trigger></ControlTemplate.Triggers></ControlTemplate>");
  Grid.SetColumn(toggle, 2); grid.Children.Add(toggle); parent.Children.Add(grid); return toggle;
 }
 [System.Runtime.InteropServices.DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
 static SolidColorBrush Brush(string value) { return (SolidColorBrush)new BrushConverter().ConvertFromString(value); }
 static TextBlock Label(string text, double size, string color) { return new TextBlock { Text = text, FontSize = size, Foreground = Brush(color), TextAlignment = TextAlignment.Center, TextWrapping = TextWrapping.Wrap }; }
 static Button MakeButton(string text, bool primary) {
  var b = new Button { Content = text, FontSize = 14, FontWeight = FontWeights.Medium, Cursor = System.Windows.Input.Cursors.Hand, Foreground = Brush(primary ? "#202020" : "#ADADA8"), Background = primary ? new LinearGradientBrush(Color.FromRgb(242, 241, 237), Color.FromRgb(207, 206, 201), 90) : (Brush)Brush("#252525"), BorderBrush = Brush(primary ? "#F9F8F4" : "#454545"), BorderThickness = new Thickness(primary ? 1 : 0) };
  b.Template = (ControlTemplate)System.Windows.Markup.XamlReader.Parse("<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'><Border Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='9' Padding='{TemplateBinding Padding}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter Property='Opacity' Value='0.88'/></Trigger><Trigger Property='IsPressed' Value='True'><Setter Property='Opacity' Value='0.7'/></Trigger><Trigger Property='IsEnabled' Value='False'><Setter Property='Opacity' Value='0.45'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter Property='BorderBrush' Value='#999999'/></Trigger></ControlTemplate.Triggers></ControlTemplate>");
  return b;
 }
}
