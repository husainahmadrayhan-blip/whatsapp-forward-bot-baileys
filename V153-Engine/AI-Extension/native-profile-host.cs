using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.Management;
using System.Collections.Generic;
using System.Web.Script.Serialization;

public class NativeProfileHost {
  static string JsonEscape(string s) { return new JavaScriptSerializer().Serialize(s ?? ""); }
  static void WriteMessage(string json) {
    byte[] b=Encoding.UTF8.GetBytes(json); byte[] len=BitConverter.GetBytes(b.Length);
    Stream o=Console.OpenStandardOutput(); o.Write(len,0,4); o.Write(b,0,b.Length); o.Flush();
  }
  static string GetParentCommandLine() {
    int pid=Process.GetCurrentProcess().Id;
    for(int hop=0;hop<5;hop++) {
      int parentId=0; string name=""; string command="";
      using(ManagementObjectSearcher q=new ManagementObjectSearcher("SELECT ParentProcessId,Name,CommandLine FROM Win32_Process WHERE ProcessId="+pid)) {
        foreach(ManagementObject row in q.Get()) {
          parentId=Convert.ToInt32(row["ParentProcessId"]);
          name=Convert.ToString(row["Name"] ?? "");
          command=Convert.ToString(row["CommandLine"] ?? "");
        }
      }
      if(name.Equals("chrome.exe",StringComparison.OrdinalIgnoreCase))return command;
      if(parentId<=0 || parentId==pid)break;
      pid=parentId;
    }
    return "";
  }
  static string Unescape(string s) { try { return (string)new JavaScriptSerializer().DeserializeObject("\""+s+"\""); } catch { return s; } }
  static string ExtractObject(string json, string key) {
    Match m=Regex.Match(json,"\\\""+Regex.Escape(key)+"\\\"\\s*:\\s*\\{");
    if(!m.Success)return "";
    int start=m.Index+m.Length-1, depth=0; bool quoted=false, escaped=false;
    for(int i=start;i<json.Length;i++){
      char c=json[i];
      if(quoted){if(escaped)escaped=false;else if(c=='\\')escaped=true;else if(c=='\"')quoted=false;continue;}
      if(c=='\"'){quoted=true;continue;}
      if(c=='{')depth++; else if(c=='}' && --depth==0)return json.Substring(start+1,i-start-1);
    }
    return "";
  }
  static void Main() {
    try {
      Stream input=Console.OpenStandardInput(); byte[] len=new byte[4]; int n=input.Read(len,0,4); if(n!=4)return;
      int size=BitConverter.ToInt32(len,0); if(size<1||size>1024*1024)return;
      byte[] data=new byte[size]; int got=0; while(got<size){int r=input.Read(data,got,size-got);if(r<=0)return;got+=r;}
      string request=Encoding.UTF8.GetString(data);
      string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Google","Chrome","User Data");
      string local=Path.Combine(root,"Local State");
      if(!File.Exists(local)){WriteMessage("{\"ok\":false,\"profileName\":\"\",\"error\":\"Chrome Local State not found\"}");return;}
      string json=File.ReadAllText(local,Encoding.UTF8);
      string body=ExtractObject(json,"info_cache");
      var profiles=new List<KeyValuePair<string,string>>();
      foreach(Match m in Regex.Matches(body,"\\\"([^\\\"]+)\\\"\\s*:\\s*\\{[^{}]*?\\\"name\\\"\\s*:\\s*\\\"((?:\\\\.|[^\\\"])*)\\\"",RegexOptions.Singleline)) profiles.Add(new KeyValuePair<string,string>(m.Groups[1].Value,Unescape(m.Groups[2].Value)));
      string cmd=GetParentCommandLine();
      Match dir=Regex.Match(cmd,"--profile-directory(?:=|\\s+)(?:\\\"([^\\\"]+)\\\"|([^\\s]+))",RegexOptions.IgnoreCase);
      string selected=dir.Success?(dir.Groups[1].Success?dir.Groups[1].Value:dir.Groups[2].Value):"";
      string name="";
      if(selected!="") { foreach(var p in profiles) if(String.Equals(p.Key,selected,StringComparison.OrdinalIgnoreCase)){name=p.Value;break;} }
      if(name=="" && profiles.Count==1) name=profiles[0].Value;
      if(name=="") { WriteMessage("{\"ok\":false,\"profileName\":\"\",\"error\":\"Chrome process did not expose an unambiguous profile directory\"}"); return; }
      WriteMessage("{\"ok\":true,\"profileName\":"+JsonEscape(name)+",\"profileDirectory\":"+JsonEscape(selected)+"}");
    } catch(Exception e) { WriteMessage("{\"ok\":false,\"profileName\":\"\",\"error\":"+JsonEscape(e.Message)+"}"); }
  }
}
