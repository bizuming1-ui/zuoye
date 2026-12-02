#include "stm32f10x.h"

#define  KEY1 1
#define  KEY2 2
#define  KEY3 3
#define  KEY4 4

uint16_t ms_sum = 0;

uint8_t  time_aa[3] = {0,0,0} ; //小时 分钟 秒钟
uint8_t  time_buf[9] = {0,0,10,0,0,10,0,0 , 8} ; //十个—— 十个——十个  八个数码管 小时-分钟-秒钟  time_buf[8]=8代表的 显示当前数据 显示长度为8

uint8_t  alarm_aa[2] = {7,30} ; //小时 分钟
uint8_t  alarm_buf[6] = {0,0,10,0,0,5} ; //十个—— 十个   五个数码管 小时-分钟   time_buf[5]=5代表的 显示当前数据 显示长度为5

uint8_t *pp_seg  = 0 ;
uint8_t  seg_len = 0 ;

void ms_delay( unsigned int count)
{
	unsigned int i ;
	
	ms_sum = ms_sum + count;
	for( ; count > 0 ;count--)
	{
		 for( i =   0 ; i < 100 ; i ++)
		 ;
	}
	
} 

void make_time()
{
	if( ms_sum >= 1000 )//1秒时间到
	{
		ms_sum = ms_sum - 1000;
		time_aa[2] = time_aa[2] + 1;
		if( time_aa[2] >= 60)//1分钟时间到
		{
			time_aa[2] = 0;
			time_aa[1] = time_aa[1] + 1;
			if( time_aa[1] >= 60 ) //1小时 时间到
			{
				time_aa[1] = 0;
				
				time_aa[0] = (time_aa[0] + 1) ; 
			}
		}
	}
	// 拆解时间
	time_buf[0] =  time_aa[0] / 10;
	time_buf[1] =  time_aa[0] % 10;
	//time_buf[2] =  10; 
	time_buf[3] =  time_aa[1] / 10;
	time_buf[4] =  time_aa[1] % 10;
	//time_buf[5] =  10; 
	time_buf[6] =  time_aa[2] / 10;
	time_buf[7] =  time_aa[2] % 10;
	
	// 拆解闹钟
	alarm_buf[0] =  alarm_aa[0] / 10;
	alarm_buf[1] =  alarm_aa[0] % 10;
	//time_buf[2] =  10; 
	alarm_buf[3] =  alarm_aa[1] / 10;
	alarm_buf[4] =  alarm_aa[1] % 10;

}

char get_key()
{
	uint16_t key_v = 0;
	key_v = GPIO_ReadInputData(GPIOB) & 0x0f ; //
	
	if( key_v != 0x0f ) //按键 初判断 0000 0000 0000 0111
	{
		ms_delay(20); //延迟20ms
		key_v = GPIO_ReadInputData(GPIOB) & 0x0f ; //第二次读取 IO口 按键状态
		if( key_v != 0x0f ) //按键确认
		{
			
			while( (GPIO_ReadInputData(GPIOB) & 0x0f) != 0x0f )
			{
				;
			}
			
			if( (key_v & 0x01)  == 0) 
			{
				 //就说明 K1按下
				if(pp_seg == time_buf )
				{
					 pp_seg = alarm_buf;
					 seg_len = alarm_buf[5];
				}
				else // (pp_seg == alarm_buf )
				{
					 pp_seg = time_buf;
					 seg_len = time_buf[8];
				}
				return KEY1;
			}
			if( (key_v & 0x02)  == 0) 
			{
				 //就说明 K2按下
				return KEY2;
			}
			if( (key_v & 0x04)  == 0) 
			{
				 //就说明 K3按下
				return KEY3;
			}
			if( (key_v & 0x08)  == 0) 
			{
				 //就说明 K3按下
				return KEY4;
			}
		}
	}
	return 0;
}

void shumaguan( uint8_t *disp_buf , uint8_t lenth ) //disp_buf 显示谁？ lenth 显示长度 
{
	// 共阳极数码管 0-9 字模数组                                                    1011 1111
	unsigned char seg_code[11] = {0xC0,0xF9,0xA4,0xB0,0x99,0x92,0x82,0xF8,0x80,0x90 ,0xBF };
		                             //0     1    2    3    4    5     6   7    8   9
	
	uint16_t weixuan[8] = {0xfe00,0xfd00,0xfb00,0xf700,0xef00,0xdf00,0xbf00,0x7f00 };
	
	uint16_t t  = 0 , i = 0;
	
	for( i = 0 ; i < lenth ; i ++)
	{
		t = (~seg_code[ disp_buf[i] ] & 0xff) | weixuan[i];
	  GPIO_Write(GPIOC, t);
	  ms_delay(2);
	}
}

void stm32_IO_setting()
{
	GPIO_InitTypeDef GPIO_str ;	
	
	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOC , ENABLE);
	
	GPIO_str.GPIO_Pin = GPIO_Pin_All;
	GPIO_str.GPIO_Speed = GPIO_Speed_50MHz ;
	GPIO_str.GPIO_Mode = GPIO_Mode_Out_PP ;
	GPIO_Init(GPIOC , &GPIO_str); //已设置 PC口 0--15脚 为输出模式 
	
	
	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB , ENABLE);
	
	GPIO_str.GPIO_Pin = GPIO_Pin_0 | GPIO_Pin_1| GPIO_Pin_2| GPIO_Pin_3;
	GPIO_str.GPIO_Speed = GPIO_Speed_50MHz ;
	GPIO_str.GPIO_Mode = GPIO_Mode_IPU ;
	GPIO_Init(GPIOB , &GPIO_str); //已设置 PB口 0--3脚 为输入模式 
}
int main(void)
{   
  stm32_IO_setting(); 

  pp_seg = alarm_buf;
	seg_len = alarm_buf[5];
	
	while(1)
	{		
		shumaguan( pp_seg ,seg_len);
		make_time();
		get_key();
	} 

}

    //*pp_seg = 0 ,seg_len = 0;
    /*if( time_buf[6] % 2 == 0 )
		   shumaguan( time_buf , time_buf[8] );
		else
		   shumaguan( alarm_buf , alarm_buf[5] );*/