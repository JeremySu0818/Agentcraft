import sources from './upstreams.json' with {type:'json'};

const headers = {accept:'application/vnd.github+json'};
if (process.env.GITHUB_TOKEN) headers.authorization='Bearer '+process.env.GITHUB_TOKEN;
async function read(repo,route) {
    const result = await fetch('https://api.github.com/repos/'+repo+'/'+route,{
        headers,signal:AbortSignal.timeout(20000),redirect:'error'
    });
    if (!result.ok) throw new Error(repo+' HTTP '+result.status);
    return result.json();
}

for (const [repo,{commit,areas,checks}] of Object.entries(sources)) {
    const head = await read(repo,'commits/HEAD');
    const url='https://github.com/'+repo+'/compare/'+commit+'...'+head.sha;
    console.log('### ['+repo+']('+url+')\n');
    if (head.sha===commit) {
        console.log('No changes since the reviewed commit.\n');
        continue;
    }
    const diff = await read(repo,'compare/'+commit+'...'+head.sha);
    console.log(areas+'\n\n'+diff.status+', '+diff.ahead_by+' ahead and '+diff.behind_by+' behind.\n');
    // Link to source, without rendering untrusted PR text in CI summaries.
    for (const item of diff.commits.slice(-20)) console.log('- ['+item.sha.slice(0,12)+'](https://github.com/'+repo+'/commit/'+item.sha+')');
    console.log('\nReview the complete comparison and run '+checks+' plus the full release checks.\n');
}
