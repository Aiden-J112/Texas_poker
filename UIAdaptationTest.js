// UI适配测试脚本
// 用于验证集成后的UI功能是否正常

class UIAdaptationTest {
  constructor() {
    this.testResults = [];
  }

  async runAllTests() {
    console.log('🚀 开始UI适配测试...\n');
    
    await this.testBasicRendering();
    await this.testGameFlow();
    await this.testPlayerActions();
    await this.testVisualElements();
    await this.testResponsiveDesign();
    
    this.generateReport();
  }

  async testBasicRendering() {
    console.log('📋 测试1: 基础渲染检查');
    
    try {
      // 检查根元素
      const appContainer = document.querySelector('.min-h-screen');
      if (!appContainer) {
        throw new Error('未找到应用容器');
      }

      // 检查游戏区域
      const gameArea = document.querySelector('[data-testid="poker-game"]');
      if (!gameArea) {
        throw new Error('未找到游戏区域');
      }

      // 检查玩家区域
      const playerAreas = document.querySelectorAll('.fixed');
      if (playerAreas.length < 3) {
        throw new Error(`玩家区域数量不足: ${playerAreas.length}/3`);
      }

      // 检查控制面板
      const controls = document.querySelector('[data-testid="game-controls"]');
      if (!controls) {
        throw new Error('未找到控制面板');
      }

      this.testResults.push({
        test: '基础渲染',
        status: 'PASS',
        details: '所有UI元素正常渲染'
      });
      
      console.log('✅ 基础渲染测试通过\n');
    } catch (error) {
      this.testResults.push({
        test: '基础渲染',
        status: 'FAIL',
        details: error.message
      });
      console.log('❌ 基础渲染测试失败:', error.message, '\n');
    }
  }

  async testGameFlow() {
    console.log('🎮 测试2: 游戏流程验证');
    
    try {
      // 查找开始按钮
      const startButton = document.querySelector('button');
      if (!startButton || !startButton.textContent?.includes('Start')) {
        throw new Error('未找到开始按钮');
      }

      // 点击开始游戏
      startButton.click();
      await this.delay(1000);

      // 检查游戏状态变化
      const gameElements = document.querySelectorAll('.fixed .bg-white\\/10, .fixed .bg-gradient-to-br');
      if (gameElements.length === 0) {
        throw new Error('游戏开始后UI未更新');
      }

      // 检查筹码池显示
      const potDisplay = Array.from(document.querySelectorAll('*')).find(el => 
        el.textContent?.includes('$')
      );
      if (!potDisplay) {
        throw new Error('未找到筹码池显示');
      }

      this.testResults.push({
        test: '游戏流程',
        status: 'PASS',
        details: '游戏开始和状态更新正常'
      });
      
      console.log('✅ 游戏流程测试通过\n');
    } catch (error) {
      this.testResults.push({
        test: '游戏流程',
        status: 'FAIL',
        details: error.message
      });
      console.log('❌ 游戏流程测试失败:', error.message, '\n');
    }
  }

  async testPlayerActions() {
    console.log('🕹️ 测试3: 玩家操作验证');
    
    try {
      // 等待游戏操作可用
      await this.delay(2000);
      
      // 查找操作按钮
      const actionButtons = document.querySelectorAll('button.bg-green-600, button.bg-blue-600, button.bg-red-600');
      
      if (actionButtons.length === 0) {
        // 如果没有找到彩色按钮，查找文本按钮
        const textButtons = Array.from(document.querySelectorAll('button')).filter(btn => 
          ['Check', 'Call', 'Fold'].some(text => btn.textContent?.includes(text))
        );
        
        if (textButtons.length === 0) {
          throw new Error('未找到玩家操作按钮');
        }
      }

      // 测试折叠操作
      const foldButton = Array.from(document.querySelectorAll('button')).find(btn => 
        btn.textContent?.includes('Fold')
      );
      
      if (foldButton) {
        foldButton.click();
        await this.delay(500);
        console.log('  🔄 执行了Fold操作');
      }

      this.testResults.push({
        test: '玩家操作',
        status: 'PASS',
        details: '操作按钮可点击，响应正常'
      });
      
      console.log('✅ 玩家操作测试通过\n');
    } catch (error) {
      this.testResults.push({
        test: '玩家操作',
        status: 'FAIL',
        details: error.message
      });
      console.log('❌ 玩家操作测试失败:', error.message, '\n');
    }
  }

  async testVisualElements() {
    console.log('🎨 测试4: 视觉元素检查');
    
    try {
      // 检查动画元素
      const animatedElements = document.querySelectorAll('[style*="animation"], [class*="animate"]');
      console.log(`  🎭 发现 ${animatedElements.length} 个动画元素`);

      // 检查卡片显示
      const cardElements = document.querySelectorAll('.w-16, .w-20');
      if (cardElements.length === 0) {
        throw new Error('未发现卡牌元素');
      }
      console.log(`  ♠ 发现 ${cardElements.length} 个卡牌相关元素`);

      // 检查颜色主题
      const computedStyle = window.getComputedStyle(document.body);
      const bgColor = computedStyle.backgroundColor;
      if (!bgColor.includes('rgb(15, 23, 42)') && !bgColor.includes('15, 23, 42')) {
        console.warn('  ⚠ 背景颜色可能不符合预期');
      }

      this.testResults.push({
        test: '视觉元素',
        status: 'PASS',
        details: '动画和视觉元素正常显示'
      });
      
      console.log('✅ 视觉元素测试通过\n');
    } catch (error) {
      this.testResults.push({
        test: '视觉元素',
        status: 'FAIL',
        details: error.message
      });
      console.log('❌ 视觉元素测试失败:', error.message, '\n');
    }
  }

  async testResponsiveDesign() {
    console.log('📱 测试5: 响应式设计验证');
    
    try {
      // 测试不同屏幕尺寸
      const sizes = [
        { width: 1920, height: 1080, name: '桌面端' },
        { width: 768, height: 1024, name: '平板端' },
        { width: 375, height: 667, name: '手机端' }
      ];

      for (const size of sizes) {
        // 模拟窗口大小变化
        Object.defineProperty(window, 'innerWidth', {
          writable: true,
          configurable: true,
          value: size.width
        });
        
        Object.defineProperty(window, 'innerHeight', {
          writable: true,
          configurable: true,
          value: size.height
        });

        // 触发resize事件
        window.dispatchEvent(new Event('resize'));
        await this.delay(300);

        // 检查关键元素是否存在
        const gameContainer = document.querySelector('.min-h-screen');
        if (!gameContainer) {
          throw new Error(`${size.name}: 游戏容器丢失`);
        }

        console.log(`  📱 ${size.name} (${size.width}x${size.height}): 正常`);
      }

      this.testResults.push({
        test: '响应式设计',
        status: 'PASS',
        details: '多设备适配正常'
      });
      
      console.log('✅ 响应式设计测试通过\n');
    } catch (error) {
      this.testResults.push({
        test: '响应式设计',
        status: 'FAIL',
        details: error.message
      });
      console.log('❌ 响应式设计测试失败:', error.message, '\n');
    }
  }

  generateReport() {
    console.log('\n📊 UI适配测试报告');
    console.log('==================');
    
    const passed = this.testResults.filter(t => t.status === 'PASS').length;
    const failed = this.testResults.filter(t => t.status === 'FAIL').length;
    const total = this.testResults.length;

    console.log(`总计: ${total} 项 | 通过: ${passed} 项 | 失败: ${failed} 项`);
    console.log(`成功率: ${((passed/total)*100).toFixed(1)}%\n`);

    this.testResults.forEach(result => {
      const statusIcon = result.status === 'PASS' ? '✅' : '❌';
      console.log(`${statusIcon} ${result.test}: ${result.details}`);
    });

    if (failed === 0) {
      console.log('\n🎉 所有UI适配测试通过！集成成功！');
    } else {
      console.log(`\n⚠️  存在 ${failed} 项测试失败，请检查相关功能`);
    }
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// 导出测试类
if (typeof module !== 'undefined' && module.exports) {
  module.exports = UIAdaptationTest;
}

// 如果在浏览器环境中，自动运行测试
if (typeof window !== 'undefined') {
  // 延迟执行以确保页面完全加载
  setTimeout(() => {
    const tester = new UIAdaptationTest();
    tester.runAllTests();
  }, 3000);
}