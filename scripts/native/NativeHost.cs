using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public static class NativeHost {
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long a,b;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct Counters {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public Basic basic;public Counters counters;public UIntPtr a,b,c,d;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,IntPtr data,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer {MaxJsonLength=1048576};
 static bool ReadAll(Stream stream,byte[] buffer){int offset=0;while(offset<buffer.Length){int n=stream.Read(buffer,offset,buffer.Length-offset);if(n==0)return false;offset+=n;}return true;}
 [STAThread] public static int Main(string[] args){
  IntPtr job=IntPtr.Zero;Process child=null;
  try {
   string root=AppDomain.CurrentDomain.BaseDirectory;
   var manifest=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root,"host-identity.json")));
   if(args.Length<1 || args[0]!=(string)manifest["origin"])return 3;
   job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Win32Exception();
   var limits=new Limits();limits.basic.flags=0x2000;
   int size=Marshal.SizeOf(typeof(Limits));IntPtr memory=Marshal.AllocHGlobal(size);
   try{Marshal.StructureToPtr(limits,memory,false);if(!SetInformationJobObject(job,9,memory,(uint)size))throw new Win32Exception();}finally{Marshal.FreeHGlobal(memory);}
   var start=new ProcessStartInfo(Path.Combine(root,"runtime","node.exe"),"\""+Path.Combine(root,"native","native-agent.mjs")+"\"");
   start.WorkingDirectory=root;start.UseShellExecute=false;start.CreateNoWindow=true;start.RedirectStandardInput=true;start.RedirectStandardOutput=true;start.RedirectStandardError=true;
   // Do not inherit unrelated API keys into local tools.
   // Same list as minimalEnvironment() in run-process.ts: what Windows build tools need, never credential-like names.
   var keep=new HashSet<string>(new[]{"PATH","PATHEXT","SYSTEMROOT","SYSTEMDRIVE","WINDIR","TEMP","TMP","USERPROFILE","HOMEDRIVE","HOMEPATH","APPDATA","LOCALAPPDATA","PROGRAMFILES","PROGRAMFILES(X86)","PROGRAMW6432","PROGRAMDATA","ALLUSERSPROFILE","PUBLIC","COMMONPROGRAMFILES","COMMONPROGRAMFILES(X86)","COMMONPROGRAMW6432","COMSPEC","OS","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","PROCESSOR_IDENTIFIER","PROCESSOR_LEVEL","PROCESSOR_REVISION","USERNAME","USERDOMAIN","COMPUTERNAME","PSMODULEPATH","DRIVERDATA","VCTOOLSINSTALLDIR","VSINSTALLDIR","WINDOWSSDKDIR","INCLUDE","LIB","LIBPATH","GPT_AGENT_DATA_DIR"},StringComparer.OrdinalIgnoreCase);
   var prefixes=new[]{"UE-","UE_","DOTNET_","MSBUILD","NUGET_","VS1","VCPKG_"};
   var secret=new System.Text.RegularExpressions.Regex("TOKEN|SECRET|PASSW|PWD|KEY|CREDENTIAL|AUTH|COOKIE|SESSION",System.Text.RegularExpressions.RegexOptions.IgnoreCase);
   var keys=new List<string>();foreach(string key in start.EnvironmentVariables.Keys)keys.Add(key);
   foreach(string key in keys){bool prefixed=false;foreach(var p in prefixes)if(key.StartsWith(p,StringComparison.OrdinalIgnoreCase))prefixed=true;if(!keep.Contains(key)&&!(prefixed&&!secret.IsMatch(key)))start.EnvironmentVariables.Remove(key);}
   child=Process.Start(start);
   // Node is blocked on the first packet. It cannot create grandchildren before assignment.
   if(!AssignProcessToJobObject(job,child.Handle)){try{child.Kill();}catch{}throw new Win32Exception();}
   Stream output=Console.OpenStandardOutput(),input=Console.OpenStandardInput();
   child.ErrorDataReceived+=(s,e)=>{};child.BeginErrorReadLine();
   Task.Run(()=>{try{child.StandardOutput.BaseStream.CopyTo(output);output.Flush();}catch{}finally{Environment.Exit(0);}});
   // Installer can ask all instances from this exact install to stop. No resident supervisor.
   string eventName="Local\\GPTAgent.Stop."+ProductPaths.InstallId(root);
   var stop=new EventWaitHandle(false,EventResetMode.ManualReset,eventName);
   Task.Run(()=>{stop.WaitOne();Environment.Exit(0);});
   while(true){byte[] header=new byte[4];if(!ReadAll(input,header))break;uint length=BitConverter.ToUInt32(header,0);if(length==0||length>1048576)return 4;byte[] bytes=new byte[length];if(!ReadAll(input,bytes))return 4;
    var packet=Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(bytes));
    object method;if(packet.TryGetValue("method",out method)&&(string)method=="agent/choose_workspace"){
     string folder=FolderPicker.Choose();packet["method"]="agent/set_workspace";object previous;var parameters=packet.TryGetValue("params",out previous)?previous as Dictionary<string,object>:null;if(parameters==null)parameters=new Dictionary<string,object>();parameters["root"]=folder;packet["params"]=parameters;bytes=Encoding.UTF8.GetBytes(Json.Serialize(packet));header=BitConverter.GetBytes(bytes.Length);
    }
    child.StandardInput.BaseStream.Write(header,0,4);child.StandardInput.BaseStream.Write(bytes,0,bytes.Length);child.StandardInput.BaseStream.Flush();
   }
   return 0;
  }catch(Exception e){Console.Error.WriteLine("Lumen Link: "+e.Message);return 1;}
  finally{if(job!=IntPtr.Zero)CloseHandle(job);if(child!=null)child.Dispose();}
 }
}

public static class ProductPaths {
 public static string InstallId(string root){using(var sha=System.Security.Cryptography.SHA256.Create())return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(root).TrimEnd('\\').ToLowerInvariant()))).Replace("-","").Substring(0,24);}
}

// Windows' current folder picker, rather than the legacy tree-only dialog.
public static class FolderPicker {
 [ComImport,Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialog {}
 [ComImport,Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IFileDialog {
  [PreserveSig]int Show(IntPtr owner);void SetFileTypes(uint count,IntPtr types);void SetFileTypeIndex(uint index);void GetFileTypeIndex(out uint index);void Advise(IntPtr events,out uint cookie);void Unadvise(uint cookie);void SetOptions(uint options);void GetOptions(out uint options);void SetDefaultFolder(IntPtr item);void SetFolder(IntPtr item);void GetFolder(out IntPtr item);void GetCurrentSelection(out IntPtr item);void SetFileName([MarshalAs(UnmanagedType.LPWStr)]string name);void GetFileName(out IntPtr name);void SetTitle([MarshalAs(UnmanagedType.LPWStr)]string title);void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)]string title);void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)]string title);void GetResult(out IShellItem item);
 }
 [ComImport,Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IShellItem {void BindToHandler(IntPtr bind,ref Guid handler,ref Guid iid,out IntPtr result);void GetParent(out IShellItem parent);void GetDisplayName(uint kind,out IntPtr name);void GetAttributes(uint mask,out uint attributes);void Compare(IShellItem other,uint hint,out int order);}
 public static string Choose(){object instance=new FileOpenDialog();try{var dialog=(IFileDialog)instance;dialog.SetOptions(0x20|0x40|0x800|0x1000);dialog.SetTitle("Lumen Link — выберите проект");if(dialog.Show(IntPtr.Zero)!=0)return null;IShellItem item;dialog.GetResult(out item);try{IntPtr value;item.GetDisplayName(0x80058000,out value);try{return Marshal.PtrToStringUni(value);}finally{Marshal.FreeCoTaskMem(value);}}finally{Marshal.ReleaseComObject(item);}}finally{Marshal.ReleaseComObject(instance);}}
}
