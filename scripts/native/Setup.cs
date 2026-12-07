using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Web.Script.Serialization;
using Microsoft.Win32;

public static class Setup {
 public const string Version="1.13.0";
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
 static string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","GPT-Agent");
 static bool test=false;
 static string HostName {get{return test?"com.innvoices.gpt_agent.test":"com.innvoices.gpt_agent";}}
 static string UninstallKey {get{return "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\"+(test?"GPT-Agent-Test":"GPT-Agent");}}
 static string HostKey(string browser){return "Software\\"+browser+"\\NativeMessagingHosts\\"+HostName;}
 static void NoLinks(string path){for(var item=new DirectoryInfo(Path.GetFullPath(path));item!=null;item=item.Parent)if(item.Exists&&(item.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("Папка установки не должна проходить через ссылку: "+item.FullName);}
 static void RemoveChild(string target,string owner){string absolute=Path.GetFullPath(target),parent=Path.GetFullPath(owner).TrimEnd('\\')+"\\";if(!absolute.StartsWith(parent,StringComparison.OrdinalIgnoreCase))throw new IOException("Unsafe cleanup path");if(!Directory.Exists(absolute))return;NoLinks(absolute);foreach(string child in Directory.EnumerateDirectories(absolute,"*",SearchOption.AllDirectories))NoLinks(child);Directory.Delete(absolute,true);}
 static void WriteJson(string file,object value){string temporary=file+".tmp";File.WriteAllText(temporary,Json.Serialize(value),new UTF8Encoding(false));if(File.Exists(file))File.Replace(temporary,file,null);else File.Move(temporary,file);}
 static void Extract(string target){using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")){if(input==null)throw new IOException("В установщике отсутствует комплект приложения.");using(var zip=new ZipArchive(input,ZipArchiveMode.Read))foreach(var entry in zip.Entries){string destination=Path.GetFullPath(Path.Combine(target,entry.FullName));if(!destination.StartsWith(Path.GetFullPath(target).TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("Unsafe package entry");if(entry.FullName.EndsWith("/")||entry.FullName.EndsWith("\\")){Directory.CreateDirectory(destination);continue;}Directory.CreateDirectory(Path.GetDirectoryName(destination));using(var source=entry.Open())using(var output=File.Create(destination))source.CopyTo(output);}}}
 static void Verify(string stage){var list=Json.Deserialize<Dictionary<string,string>>(File.ReadAllText(Path.Combine(stage,"checksums.json")));foreach(var item in list){string file=Path.GetFullPath(Path.Combine(stage,item.Key));if(!file.StartsWith(stage.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new IOException("Unsafe checksum path");using(var sha=SHA256.Create())using(var input=File.OpenRead(file)){string actual=BitConverter.ToString(sha.ComputeHash(input)).Replace("-","").ToLowerInvariant();if(actual!=item.Value)throw new IOException("Повреждён файл комплекта: "+item.Key);}}}
 static void StopNative(){string prefix=Path.GetFullPath(root).TrimEnd('\\')+"\\";foreach(var process in Process.GetProcessesByName("GPT-Agent.NativeHost")){try{string file=process.MainModule.FileName;if(!Path.GetFullPath(file).StartsWith(prefix,StringComparison.OrdinalIgnoreCase))continue;string name="Local\\GPTAgent.Stop."+ProductPaths.InstallId(Path.GetDirectoryName(file));try{using(var signal=EventWaitHandle.OpenExisting(name))signal.Set();}catch(WaitHandleCannotBeOpenedException){}if(!process.WaitForExit(3000)){process.Kill();if(!process.WaitForExit(2000))throw new IOException("Не удалось завершить GPT-Agent.");}}finally{process.Dispose();}}}
 static void RetireLegacy(){if(test)return;
  string legacy=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"INNVoices","GPT-Agent");
  string auth=Path.Combine(legacy,"browser","bridge-auth.json");
  if(File.Exists(auth)){var values=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(auth));object token;if(values.TryGetValue("token",out token)){
   try{
    var probe=(System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:8098/status");probe.Proxy=null;probe.Timeout=7000;probe.Headers["X-GPT-Agent-Token"]=(string)token;
    Dictionary<string,object> status;using(var response=probe.GetResponse())using(var reader=new StreamReader(response.GetResponseStream()))status=Json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
    object isLauncher,pid;if(!status.TryGetValue("launcher",out isLauncher)||!(bool)isLauncher||!status.TryGetValue("pid",out pid))throw new IOException("На старом порту отвечает другое приложение.");
    Process previous=null;try{previous=Process.GetProcessById(Convert.ToInt32(pid));}catch(ArgumentException){}
    try{var request=(System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:8098/quit");request.Proxy=null;request.Method="POST";request.ContentLength=0;request.Timeout=7000;request.Headers["X-GPT-Agent-Token"]=(string)token;using(var response=request.GetResponse()){}if(previous!=null&&!previous.WaitForExit(8000))throw new IOException("Прежний мост ещё завершает работу. Повторите установку после его остановки.");}finally{if(previous!=null)previous.Dispose();}
   }
   catch(System.Net.WebException e){if(e.Status!=System.Net.WebExceptionStatus.ConnectFailure)throw new IOException("Не удалось остановить прежний мост. Установка сохранена без переключения.",e);}
  }}
  string shortcut=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),"GPT-Agent.lnk");
  if(File.Exists(shortcut)){Type type=Type.GetTypeFromProgID("WScript.Shell");dynamic shell=Activator.CreateInstance(type);dynamic link=shell.CreateShortcut(shortcut);string arguments=link.Arguments;if(arguments.IndexOf("browser-service.pyw",StringComparison.OrdinalIgnoreCase)>=0)File.Delete(shortcut);System.Runtime.InteropServices.Marshal.FinalReleaseComObject(link);System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell);}
 }
 public static void Install(Action<string> progress){
  root=Path.GetFullPath(root);if(root.Length<12)throw new IOException("Invalid install directory");NoLinks(root);Directory.CreateDirectory(root);
  string marker=Path.Combine(root,"install.json");if(Directory.EnumerateFileSystemEntries(root).Any()&&!File.Exists(marker))throw new IOException("Папка занята другим приложением.");
  if(File.Exists(marker)&&!File.ReadAllText(marker).Contains("GPT-Agent.Native"))throw new IOException("Invalid product marker");
  string stage=Path.Combine(root,"stage-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(stage);
  string app=Path.Combine(root,"app"),extension=Path.Combine(root,"extension"),oldApp=Path.Combine(root,"app.previous"),oldExtension=Path.Combine(root,"extension.previous");
  bool backedApp=false,backedExtension=false,publishedApp=false,publishedExtension=false,committed=false;
  try{
   progress("Распаковываю и проверяю комплект…");Extract(stage);Verify(stage);
   progress("Завершаю предыдущую версию…");StopNative();RetireLegacy();
   RemoveChild(oldApp,root);RemoveChild(oldExtension,root);
   if(Directory.Exists(app)){Directory.Move(app,oldApp);backedApp=true;}
   if(Directory.Exists(extension)){Directory.Move(extension,oldExtension);backedExtension=true;}
   Directory.Move(Path.Combine(stage,"app"),app);publishedApp=true;
   Directory.Move(Path.Combine(stage,"extension"),extension);publishedExtension=true;
   progress("Подключаю расширение к Windows…");
   var identity=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(app,"host-identity.json")));
   string hostManifest=Path.Combine(root,"native-host.json");
   WriteJson(hostManifest,new {name=HostName,description="Lumen Link local tools",path=Path.Combine(app,"GPT-Agent.NativeHost.exe"),type="stdio",allowed_origins=new[]{(string)identity["origin"]}});
   foreach(string browser in new[]{"Google\\Chrome","Microsoft\\Edge"})using(var key=Registry.CurrentUser.CreateSubKey(HostKey(browser)))key.SetValue("",hostManifest);
   string installed=Path.Combine(root,"GPT-Agent.Uninstall.exe");File.Copy(Path.Combine(app,"GPT-Agent.Uninstall.exe"),installed,true);
   using(var key=Registry.CurrentUser.CreateSubKey(UninstallKey)){key.SetValue("DisplayName","Lumen Link");key.SetValue("DisplayVersion",Version);key.SetValue("Publisher","INNVoices");key.SetValue("InstallLocation",root);key.SetValue("DisplayIcon",Path.Combine(app,"GPT-Agent.NativeHost.exe"));key.SetValue("UninstallString","\""+installed+"\" --uninstall");key.SetValue("NoModify",1);key.SetValue("NoRepair",1);}
   WriteJson(marker,new {product="GPT-Agent.Native",version=Version});
   committed=true;
   // Backup cleanup must not roll back a committed installation one directory at a time.
   try{RemoveChild(oldApp,root);RemoveChild(oldExtension,root);}catch(IOException){}catch(UnauthorizedAccessException){}
   progress("Установлено. Осталось подключить папку в Chrome.");
  }catch{
   if(!committed){
    if(publishedExtension)RemoveChild(extension,root);
    if(backedExtension)Directory.Move(oldExtension,extension);
    if(publishedApp)RemoveChild(app,root);
    if(backedApp)Directory.Move(oldApp,app);
   }
   throw;
  }finally{RemoveChild(stage,root);}
 }
 public static void Uninstall(){
  string marker=Path.Combine(root,"install.json");NoLinks(root);if(!File.Exists(marker)||!File.ReadAllText(marker).Contains("GPT-Agent.Native"))throw new IOException("Не найдена установка GPT-Agent.");StopNative();
  foreach(string browser in new[]{"Google\\Chrome","Microsoft\\Edge"}){using(var key=Registry.CurrentUser.OpenSubKey(HostKey(browser))){if(key!=null&&!String.Equals((string)key.GetValue(""),Path.Combine(root,"native-host.json"),StringComparison.OrdinalIgnoreCase))throw new IOException("Регистрация принадлежит другой установке.");}Registry.CurrentUser.DeleteSubKeyTree(HostKey(browser),false);}
  Registry.CurrentUser.DeleteSubKeyTree(UninstallKey,false);
  RemoveChild(Path.Combine(root,"extension"),root);RemoveChild(Path.Combine(root,"app"),root);RemoveChild(Path.Combine(root,"app.previous"),root);RemoveChild(Path.Combine(root,"extension.previous"),root);
  foreach(string name in new[]{"install.json","native-host.json"}){string file=Path.Combine(root,name);if(File.Exists(file))File.Delete(file);}
  string installed=Path.Combine(root,"GPT-Agent.Uninstall.exe");if(File.Exists(installed))File.Delete(installed);
  if(Directory.Exists(root)&&!Directory.EnumerateFileSystemEntries(root).Any())Directory.Delete(root);
 }
 [STAThread] public static int Main(string[] args){
  bool remove=args.Contains("--uninstall")||Path.GetFileName(Assembly.GetExecutingAssembly().Location)=="GPT-Agent.Uninstall.exe",silent=args.Contains("--silent");test=args.Contains("--test-mode");
  int index=Array.IndexOf(args,"--root");if(index>=0){if(!test||index+1>=args.Length)return 2;root=Path.GetFullPath(args[index+1]);}
  // Run the small uninstaller from Temp so installed files can all be removed.
  if(remove&&String.Equals(Assembly.GetExecutingAssembly().Location,Path.Combine(root,"GPT-Agent.Uninstall.exe"),StringComparison.OrdinalIgnoreCase)){
   string temporary=Path.Combine(Path.GetTempPath(),"GPT-Agent-Uninstall-"+Guid.NewGuid().ToString("N")+".exe");File.Copy(Assembly.GetExecutingAssembly().Location,temporary);
   Process.Start(new ProcessStartInfo(temporary,String.Join(" ",args.Select(arg=>"\""+arg.Replace("\"","")+"\""))){UseShellExecute=true});return 0;
  }
  if(silent){try{if(remove)Uninstall();else Install(_=>{});return 0;}catch(Exception e){File.WriteAllText(Path.Combine(Path.GetTempPath(),"GPT-Agent-setup-error.txt"),e.ToString());return 1;}}
  var application=new Application();var window=new SetupWindow(remove);
  int preview=Array.IndexOf(args,"--render-preview");
  if(preview>=0&&preview+1<args.Length){var content=(FrameworkElement)window.Content;window.Content=null;var surface=new Border{Width=440,Height=390,Background=window.Background,Child=content};surface.Measure(new Size(440,390));surface.Arrange(new Rect(0,0,440,390));surface.UpdateLayout();var bitmap=new System.Windows.Media.Imaging.RenderTargetBitmap(440,390,96,96,PixelFormats.Pbgra32);bitmap.Render(surface);var encoder=new System.Windows.Media.Imaging.PngBitmapEncoder();encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));using(var file=File.Create(args[preview+1]))encoder.Save(file);return 0;}
  application.Run(window);return 0;
 }
 public static bool HasLocalInstall {get{return File.Exists(Path.Combine(root,"install.json"));}}
 public static string ExtensionPath {get{return Path.Combine(root,"extension");}}
}

public sealed class SetupWindow:Window {
 bool working,finished; readonly bool upgrading=Setup.HasLocalInstall;
 TextBlock subtitle,status; Button primary,close; ProgressBar progress;
 public SetupWindow(bool remove){
  Title="Lumen Link";Width=440;Height=390;ResizeMode=ResizeMode.NoResize;WindowStartupLocation=WindowStartupLocation.CenterScreen;WindowStyle=WindowStyle.None;Background=Brush("#191919");Foreground=Brush("#EEEDE9");FontFamily=new FontFamily("Segoe UI Variable, Segoe UI");
  var frame=new Border{BorderBrush=Brush("#454545"),BorderThickness=new Thickness(1),Background=new LinearGradientBrush(Color.FromRgb(43,43,43),Color.FromRgb(22,22,22),75)};Content=frame;
  var layout=new Grid();frame.Child=layout;
  layout.MouseLeftButtonDown+=(s,e)=>{if(e.OriginalSource==layout||e.OriginalSource==frame)DragMove();};
  close=MakeButton("×",false);close.Width=32;close.Height=32;close.HorizontalAlignment=HorizontalAlignment.Right;close.VerticalAlignment=VerticalAlignment.Top;close.Margin=new Thickness(0,10,10,0);close.ToolTip="Закрыть";System.Windows.Automation.AutomationProperties.SetName(close,"Закрыть");close.Click+=(s,e)=>Close();layout.Children.Add(close);
  var body=new StackPanel{Margin=new Thickness(40,48,40,28),VerticalAlignment=VerticalAlignment.Top};layout.Children.Add(body);
  var logo=new Grid{Width=64,Height=64,HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(0,0,0,22)};
  var tile=new Border{CornerRadius=new CornerRadius(19),BorderThickness=new Thickness(1),BorderBrush=Brush("#777671"),Background=new LinearGradientBrush(Color.FromRgb(77,77,75),Color.FromRgb(40,40,39),90)};logo.Children.Add(tile);
  var mark=new TextBlock{Text="◒",FontSize=39,Foreground=Brush("#E8E7E2"),HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(0,-4,0,0)};logo.Children.Add(mark);body.Children.Add(logo);
  var title=Label("Lumen Link",28,"#F1F0EC");title.FontWeight=FontWeights.SemiBold;body.Children.Add(title);
  subtitle=Label(remove?"Удаление приложения":"Ваш проект в ChatGPT",14,"#ACABA6");subtitle.Margin=new Thickness(0,7,0,0);body.Children.Add(subtitle);
  status=Label("",12,"#BCBBB6");status.Margin=new Thickness(0,14,0,0);status.MaxHeight=90;body.Children.Add(status);
  var bottom=new StackPanel{VerticalAlignment=VerticalAlignment.Bottom,Margin=new Thickness(40,0,40,30)};layout.Children.Add(bottom);
  progress=new ProgressBar{Height=2,IsIndeterminate=true,Visibility=Visibility.Hidden,Foreground=Brush("#E7E6E0"),Background=Brush("#393939"),BorderThickness=new Thickness(0),Margin=new Thickness(0,0,0,16)};bottom.Children.Add(progress);
  primary=MakeButton(remove?"Удалить":upgrading?"Обновить":"Установить",true);primary.Height=44;primary.IsDefault=true;bottom.Children.Add(primary);
  primary.Click+=async(s,e)=>{
   if(finished){Close();return;}
   working=true;primary.IsEnabled=false;close.IsEnabled=false;progress.Visibility=Visibility.Visible;status.Text="";subtitle.Text=remove?"Удаление…":upgrading?"Обновление…":"Установка…";
   try{await Task.Run(()=>{if(remove)Setup.Uninstall();else Setup.Install(t=>Dispatcher.Invoke(()=>status.Text=t));});
    finished=true;subtitle.Text=remove?"Удалено":"Готово";
    status.Text=remove?"":"Выберите открытую папку в Chrome → Загрузить распакованное расширение.";
    if(!remove){
     try{Process.Start(new ProcessStartInfo(Setup.ExtensionPath){UseShellExecute=true});}
     catch(Exception){status.Text="Папка расширения:\n"+Setup.ExtensionPath;Height=460;status.MaxHeight=140;}
    }
    primary.Content="Готово";
   }catch(Exception error){subtitle.Text="Не удалось завершить";status.Text=error.Message;status.Foreground=Brush("#EDADAD");Height=460;status.MaxHeight=140;primary.Content="Повторить";}
   finally{working=false;primary.IsEnabled=true;close.IsEnabled=true;progress.Visibility=Visibility.Hidden;primary.Focus();}
  };
  Closing+=(s,e)=>{if(working)e.Cancel=true;};KeyDown+=(s,e)=>{if(e.Key==System.Windows.Input.Key.Escape&&!working)Close();};Loaded+=(s,e)=>primary.Focus();
  SourceInitialized+=(s,e)=>{try{var handle=new System.Windows.Interop.WindowInteropHelper(this).Handle;int dark=1;DwmSetWindowAttribute(handle,20,ref dark,4);int corner=2;DwmSetWindowAttribute(handle,33,ref corner,4);}catch{}};
 }
 [System.Runtime.InteropServices.DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int value,int size);
 static SolidColorBrush Brush(string value){return (SolidColorBrush)new BrushConverter().ConvertFromString(value);}
 static TextBlock Label(string text,double size,string color){return new TextBlock{Text=text,FontSize=size,Foreground=Brush(color),TextAlignment=TextAlignment.Center,TextWrapping=TextWrapping.Wrap};}
 static Button MakeButton(string text,bool primary){var b=new Button{Content=text,FontSize=14,FontWeight=FontWeights.Medium,Cursor=System.Windows.Input.Cursors.Hand,Foreground=Brush(primary?"#202020":"#ADADA8"),Background=primary?new LinearGradientBrush(Color.FromRgb(242,241,237),Color.FromRgb(207,206,201),90):(System.Windows.Media.Brush)Brush("#252525"),BorderBrush=Brush(primary?"#F9F8F4":"#454545"),BorderThickness=new Thickness(primary?1:0)};
  b.Template=(ControlTemplate)System.Windows.Markup.XamlReader.Parse("<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'><Border Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='9'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter Property='Opacity' Value='0.88'/></Trigger><Trigger Property='IsPressed' Value='True'><Setter Property='Opacity' Value='0.7'/></Trigger><Trigger Property='IsEnabled' Value='False'><Setter Property='Opacity' Value='0.45'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter Property='BorderBrush' Value='#999999'/></Trigger></ControlTemplate.Triggers></ControlTemplate>");return b;}
}
