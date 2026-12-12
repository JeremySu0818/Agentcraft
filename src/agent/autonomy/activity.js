// Human view only. The JSONL journal remains the canonical replay log.
import {stripVTControlCharacters} from 'node:util';

const clean=value=>stripVTControlCharacters(String(value??''))
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' ').trim();
const coordinates=p=>p?[p.x,p.y,p.z].map(n=>Math.floor(n)).join(', '):'';
const statuses={ok:'成功',partial:'部分完成',failed:'失敗',blocked:'受阻',cancelled:'取消'};
function display(value) {
    if(Array.isArray(value))return value.map(display).join('；');
    if(value&&typeof value==='object')return Object.entries(value).map(([k,v])=>clean(k)+'='+display(v)).join(' · ');
    return clean(value);
}
function callText(call,compact) {
    const args=Object.entries(call.arguments||{}).map(([key,value])=>{
        if(key.endsWith('_json')&&typeof value==='string') {
            try {
                const records=JSON.parse(value);
                if(compact&&Array.isArray(records))return key.slice(0,-5)+'='+records.length+' 筆';
                return display(records);
            } catch {}
        }
        return clean(key)+'='+display(value);
    });
    return clean(call.name)+'('+args.join(', ')+')';
}
function output(e,compact) {
    const text=e.result?.text??'';
    if(/^[\[{]/.test(text.trim())) {
        try {
            const data=JSON.parse(text);
            if(compact) {
                if(e.name==='readMission')return '已讀取第 '+data.page+' / '+data.pages+' 頁';
                if(Array.isArray(data.records))return '已讀取 '+data.records.length+' 筆，共 '+data.total+' 筆';
                if(Array.isArray(data.next))return '共 '+data.total+' 個目標';
                if(text.length>700)return '完整資料見 activity.log（'+text.length+' 字元）';
            }
            return display(data);
        } catch {}
    }
    return clean(text);
}
export function activityLines(e,{compact=false}={}) {
    const time=new Date(e.at).toTimeString().slice(0,8);
    const lines=[];
    const add=(tag,text)=>{if(clean(text))lines.push(time+'  '+tag+'  '+clean(text));};
    // Older mining events stored the block type in the event type field.
    const type=e.broken!=null&&e.message?'mining_progress':e.type;
    switch(type) {
        case 'chat_request': add(e.source||'玩家',e.message);break;
        case 'chat_response':
        case 'model_response':
        case 'completion_audit': {
            add('Andy',e.text);
            const calls=e.calls||[];
            calls.forEach((c,i)=>add(i?'延後':'工具',callText(c,compact)));
            break;
        }
        case 'tool_result': {
            const label=statuses[e.result.status]||e.result.status;
            add(label,e.name+'  '+output(e,compact));
            break;
        }
        case 'spawn': add('上線',e.state.dimension+' ('+coordinates(e.state.position)+')');break;
        case 'mission_created': add('任務','已建立新任務');break;
        case 'mission_paused': case 'mission_interrupted': add('中斷',e.reason||type);break;
        case 'mission_completed': add('任務','驗收通過');break;
        case 'chat_error': case 'runtime_error': add('錯誤',e.error);break;
        case 'inventory_check': add('整理',e.result.text);break;
        case 'inventory_discard': add('丟棄',e.item+' × '+e.count);break;
        case 'inventory_storage': add('收納',e.dimension+' ('+coordinates(e.position)+') '+display(e.contents));break;
        case 'portal_material_progress':
            add('建門補料',e.phase+' 黑曜石 '+(e.inventory?.obsidian||0)+
                (e.gained!=null?' 本次入袋 '+e.gained:'')+
                (e.target?' ('+coordinates(e.target)+')':'')+(e.actual?' 生成結果 '+e.actual:''));
            break;
        case 'mining_progress':
            if(!compact||/failed|Cannot reach/i.test(e.message))add('採礦',e.message+' ('+coordinates(e.position)+')');
            break;
        case 'mining_gain': add('入袋',e.block+' 目前 '+e.amount);break;
        case 'mining_stalled': add('卡住',e.block+' 暫時避開 ('+coordinates(e.target)+')');break;
        default:
            if(e.amount!=null&&e.position)add('入袋',e.type+' 目前 '+e.amount);
    }
    return lines;
}
