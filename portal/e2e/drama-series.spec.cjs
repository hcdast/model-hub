const { test, expect } = require('@playwright/test');

async function setup(page, step = 2, models = []) {
  const errors = [], saves = [], paid = [];
  let project = { id:'series-fixture',revision:1,candidates:[],pendingRequests:[],history:[],plan:{
    title:'来信',story:'小雨收到一封信。',inputMode:'script',style:'绘本漫剧',styleDescription:'暖灰色调',duration:60,step,
    storyConfirmed:true,castConfirmed:true,storyboardConfirmed:false,
    characters:[{id:'rain',name:'小雨',description:'短发，米色风衣'}],scenes:[{id:'cafe',name:'咖啡馆',description:'午后暖光'}],
    shots:[{id:'s1',title:'来信',description:'小雨在窗边读信',narration:'信来了。',duration:5,characterIds:['rain'],sceneId:'cafe',shotSize:'中近景',cameraAngle:'平视',cameraMovement:'固定镜头',soundEffects:'风声',speakerId:'rain'}],
    settings:{subtitles:true,subtitleStyle:'white',musicVolume:18,resolution:'720p'},production:{provider:'akool-maas',models:{}}
  }};
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('portal-language','zh'));
  const baseURL = test.info().project.use.baseURL;
  await page.context().addCookies([{name:'portal_csrf_token',value:'series-isolated',url:baseURL}]);
  await page.route('**/*', async route => {
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==new URL(baseURL).origin)return route.abort();
    if(!url.pathname.startsWith('/api/'))return route.continue();
    let data={};
    if(url.pathname==='/api/v1/auth/refresh')data={accessToken:'fixture'};
    else if(url.pathname==='/api/v1/auth/me')data={id:'series-user',username:'Fixture',role:'user',status:'active'};
    else if(url.pathname==='/api/v1/short-dramas/models')data=models;
    else if(url.pathname==='/api/v1/short-dramas/capabilities')data={generationEnabled:true,createEnabled:true,exportEnabled:true,mp4:true,subtitles:true};
    else if(url.pathname==='/api/v1/short-dramas/series-fixture') {
      if(request.method()==='PUT'){project={...project,revision:project.revision+1,plan:request.postDataJSON().plan};saves.push(structuredClone(project.plan));}
      data=project;
    } else if(/\/(quotes|generate)$/.test(url.pathname)) {paid.push(request.postDataJSON());return route.fulfill({status:400,json:{code:400,message:'Unexpected paid generation'}});}
    else data={items:[],total:0,count:0};
    return route.fulfill({json:{code:0,data}});
  });
  await page.goto('/short-dramas/series-fixture');
  await expect(page.getByLabel('本集名称')).toHaveValue('第 1 集');
  return {errors,saves,paid,current:()=>project};
}

for(const width of [1440,390])test(`structured storyboard fields persist at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:1000});
  const state=await setup(page);
  await expect(page.getByLabel('景别',{exact:true})).toHaveValue('中近景');
  await expect(page.getByLabel('视角',{exact:true})).toHaveValue('平视');
  await expect(page.getByLabel('运镜',{exact:true})).toHaveValue('固定镜头');
  await expect(page.getByLabel('分镜音效')).toHaveValue('风声');
  await page.getByLabel('运镜',{exact:true}).fill('缓慢推近');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect.poll(()=>state.current().plan.shots[0].cameraMovement).toBe('缓慢推近');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({path:`output/drama-series-storyboard-${width}.png`,fullPage:true});
  expect(state.errors).toEqual([]);expect(state.paid).toEqual([]);
});

test('episodes share cast while retaining separate story and shot drafts after reload',async({page})=>{
  const state=await setup(page,0);
  await page.getByRole('button',{name:'新增一集',exact:true}).click();
  await expect(page.getByLabel('本集名称')).toHaveValue('第 2 集');
  await page.getByLabel('粘贴你的剧本',{exact:true}).fill('小雨走出咖啡馆。');
  await page.getByLabel('本集名称').fill('雨后');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect.poll(()=>state.current().plan.story).toBe('小雨走出咖啡馆。');
  await page.getByLabel('切换剧集',{exact:true}).first().locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'第 1 集'}).click();
  await expect(page.getByLabel('粘贴你的剧本',{exact:true})).toHaveValue('小雨收到一封信。');
  await page.reload();
  await expect(page.getByLabel('统一风格描述',{exact:true})).toHaveValue('暖灰色调');
  expect(state.current().plan.characters).toEqual([{id:'rain',name:'小雨',description:'短发，米色风衣'}]);
  expect(state.current().plan.shots[0].id).toBe('s1');
  expect(state.current().plan.episodes[0].name).toBe('雨后');
  expect(state.current().plan.episodes[0].story).toBe('小雨走出咖啡馆。');
  expect(state.errors).toEqual([]);expect(state.paid).toEqual([]);
});

test('adopting a breakdown remaps recurring characters to the shared library',async({page})=>{
  const state=await setup(page,0);
  await page.getByRole('button',{name:'导入结构化剧本',exact:true}).click();
  await page.getByLabel('结构化剧本 JSON').fill(JSON.stringify({story:'小雨出门。',styleDescription:'不同画风',characters:[{name:'小雨',description:'红裙'}],scenes:[],shots:[{description:'小雨走出门',narration:'再见。',duration:5,characters:['小雨'],speaker:'小雨',shotSize:'全景',cameraAngle:'仰视',cameraMovement:'跟拍',soundEffects:'脚步声'}]}));
  await page.getByRole('button',{name:'检查并采用选中内容',exact:true}).click();
  await page.getByRole('button',{name:'确认采用',exact:true}).click();
  await expect(page.getByLabel('角色或场景名称')).toHaveValue('小雨');
  await expect.poll(()=>state.current().plan.shots[0].speakerId).toBe('rain');
  expect(state.current().plan.characters).toHaveLength(1);
  expect(state.current().plan.characters[0].description).toBe('短发，米色风衣');
  expect(state.current().plan.styleDescription).toBe('暖灰色调');
  expect(state.current().plan.shots[0].shotSize).toBe('全景');
  expect(state.errors).toEqual([]);expect(state.paid).toEqual([]);
});

test('character production exposes composed prompts and saves a named voice binding without generation',async({page})=>{
  const configId='123456789012345678901234';
  const state=await setup(page,1,[{configId,modelId:'test-voice',name:'角色配音模型',type:'tts',provider:'test',kinds:['voice'],params:[{name:'voice_id',type:'string',default:'warm',required:true}]}]);
  await page.getByText('角色提示词、多视图与音色',{exact:true}).click();
  await page.getByText('查看完整角色提示词 · 风格 + 限制 + 描述',{exact:true}).click();
  await expect(page.getByLabel('完整角色提示词')).toHaveValue(/统一风格：[\s\S]*暖灰色调[\s\S]*角色限制：[\s\S]*A-Pose[\s\S]*角色描述：小雨/);
  await expect(page.getByRole('button',{name:'从定妆图生成三视图 / 多视图',exact:true})).toBeDisabled();
  await page.getByLabel('角色音色模型',{exact:true}).first().locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:'角色配音模型'}).click();
  await page.getByLabel('角色音色名称').fill('小雨 · 温柔女声');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect.poll(()=>state.current().plan.characters[0].voiceBinding?.name).toBe('小雨 · 温柔女声');
  expect(state.current().plan.characters[0].voiceBinding).toEqual({configId,name:'小雨 · 温柔女声',parameters:{voice_id:'warm'}});
  expect(state.errors).toEqual([]);expect(state.paid).toEqual([]);
});

for (const [button, goal] of [['优化剧情与台词','optimize'],['自动拆解角色与分镜','breakdown']]) {
  test(`${button} submits directly without a generation confirmation dialog`,async({page})=>{
    const state=await setup(page,0), quotes=[], submissions=[];
    let finish;
    const held = new Promise(resolve=>{finish=resolve;});
    await page.route('**/short-dramas/series-fixture/quotes',async route=>{
      quotes.push({body:route.request().postDataJSON(),goal:state.current().plan.scriptGoal});
      await held;
      return route.fulfill({json:{code:0,data:{id:'script-direct-quote'}}});
    });
    await page.route('**/short-dramas/series-fixture/generate',async route=>{
      submissions.push(route.request().postDataJSON());
      const project=state.current();
      project.candidates.push({id:'script-result',kind:'script',targetId:'project',projectId:project.id,status:'succeeded',source:'model',text:JSON.stringify({story:'精简后的来信故事',characters:[],scenes:[],shots:[]})});
      return route.fulfill({json:{code:0,data:project}});
    });
    await page.getByRole('button',{name:button,exact:true}).click();
    await expect.poll(()=>quotes.length).toBe(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button',{name:button,exact:true})).toBeDisabled();
    finish();
    await expect(page.getByRole('button',{name:'查看并采用',exact:true})).toBeVisible();
    expect(quotes).toEqual([{body:{kind:'script',targetIds:['project']},goal}]);
    expect(submissions).toEqual([{quoteId:'script-direct-quote'}]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.errors).toEqual([]);
  });
}

test('uncertain direct script submissions retry the original quote without a second generation request',async({page})=>{
  const state=await setup(page,0), submissions=[];
  let quotes=0;
  await page.route('**/short-dramas/series-fixture/quotes',route=>{
    quotes++;
    return route.fulfill({json:{code:0,data:{id:'original-script-quote'}}});
  });
  await page.route('**/short-dramas/series-fixture/generate',route=>{
    submissions.push(route.request().postDataJSON());
    if(submissions.length===1)return route.fulfill({status:503,json:{message:'提交响应暂时不可用'}});
    return route.fulfill({json:{code:0,data:state.current()}});
  });
  await page.getByRole('button',{name:'优化剧情与台词',exact:true}).click();
  await expect(page.getByRole('button',{name:'重试原请求',exact:true})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'重试原请求',exact:true}).click();
  await expect.poll(()=>submissions.length).toBe(2);
  expect(quotes).toBe(1);
  expect(submissions).toEqual([{quoteId:'original-script-quote'},{quoteId:'original-script-quote'}]);
  expect(state.errors).toEqual([]);
});
